import { randomUUID } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { Inbox } from "@josh-os/core";

const MAX_BYTES = 32 * 1024 * 1024;
const TYPES = {
  GIF: ["image/gif"],
  Picture: ["image/jpeg", "image/png", "image/webp", "image/avif", "image/heic", "image/heif"],
  Video: ["video/mp4", "video/webm", "video/3gpp", "video/quicktime"],
  Audio: ["audio/mpeg", "audio/mp4", "audio/ogg", "audio/webm", "audio/aac", "audio/wav", "audio/amr", "audio/3gpp"],
};

interface Request {
  device: string;
  job: { id: string; mid: string; number: string; at: number; offset: number };
  types: string[];
  viewer: ServerResponse;
  taken: boolean;
  release: () => void;
}

/** Relay a single part to a signed-in viewer, without writing media to disk or document sync. */
export class PhoneMedia {
  private readonly waiting = new Map<string, Request>();

  close() {
    for (const request of this.waiting.values()) {
      request.release();
      if (request.viewer.headersSent) request.viewer.destroy();
      else request.viewer.writeHead(503).end();
    }
  }

  request(viewer: ServerResponse, item: Inbox, offset: number): boolean {
    const mid = /^mms:(\d+)$/.exec(item.phoneKey ?? "")?.[1]
      ?? /^gm:[0-9]{1,32}:[0-9]{1,32}$/.exec(item.phoneKey ?? "")?.[0];
    const match = /^\[(GIF|Picture|Video|Audio)\](?:\n|$)/.exec(item.text.slice(offset));
    if (!mid || !match || (item.mediaOffsets && !item.mediaOffsets.includes(offset)) || (offset && item.text[offset - 1] !== "\n") ||
        item.kind !== "text" || !item.deviceId || !item.thread || item.app !== "sms") {
      viewer.writeHead(404).end();
      return false;
    }
    if (this.waiting.size >= 24) {
      viewer.writeHead(429).end();
      return false;
    }
    const id = randomUUID();
    const release = () => {
      clearTimeout(timer);
      this.waiting.delete(id);
    };
    const timer = setTimeout(() => {
      release();
      if (viewer.headersSent) viewer.destroy();
      else viewer.writeHead(504).end();
    }, 60_000);
    viewer.once("close", release);
    this.waiting.set(id, {
      device: item.deviceId, viewer, taken: false, release, types: TYPES[match[1] as keyof typeof TYPES],
      job: { id, mid, number: item.thread, at: item.at, offset },
    });
    return true;
  }

  take(device: string) {
    for (const request of this.waiting.values()) {
      if (request.device !== device || request.taken) continue;
      request.taken = true;
      return request.job;
    }
  }

  async receive(id: string, device: string, req: IncomingMessage, res: ServerResponse) {
    const request = this.waiting.get(id);
    if (!request?.taken || request.device !== device || request.viewer.headersSent) {
      res.writeHead(404).end();
      return;
    }
    const { viewer, types, release } = request;
    const type = req.headers["content-type"]?.toLowerCase() ?? "";
    const length = Number(req.headers["content-length"]);
    if (!types.includes(type) || length === 0 || length > MAX_BYTES) {
      release();
      viewer.writeHead(length > MAX_BYTES ? 413 : 404).end();
      res.writeHead(200).end();
      return;
    }
    viewer.writeHead(200, { "content-type": type, "cache-control": "private, no-store",
      "x-content-type-options": "nosniff", "content-security-policy": "sandbox; default-src 'none'",
      "cross-origin-resource-policy": "same-origin" });
    let bytes = 0;
    const bounded = new Transform({
      transform(chunk, _encoding, next) {
        bytes += chunk.length;
        next(bytes > MAX_BYTES ? new Error("Media too large") : null, chunk);
      },
    });
    try {
      await pipeline(req, bounded, viewer);
      res.writeHead(200).end();
    } catch {
      // Either side may leave while the file is travelling.
      if (!res.destroyed) res.writeHead(502).end();
    } finally {
      release();
    }
  }
}
