import { request, type IncomingMessage, type ServerResponse } from "node:http";
import { pipeline } from "node:stream";
import type { Auth } from "./auth";

const GET = new Set(["status", "chats", "messages", "media"]);
const POST = new Set(["pair", "disconnect", "start", "send", "read", "react"]);
const MEDIA_HEADERS = ["content-disposition", "content-type", "content-length", "accept-ranges", "content-range"];
const SEND_LIMIT = 36 * 1024 * 1024;
const JSON_LIMIT = 16 * 1024;

// The bridge owns the private socket. Only the signed-in Josh OS UI may use it.
export async function googleMessagesRoute(
  req: IncomingMessage, res: ServerResponse, url: URL, auth: Auth, socketPath?: string,
): Promise<void> {
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  res.setHeader("content-security-policy", "sandbox");
  res.setHeader("content-type", "application/json; charset=utf-8");
  const route = url.pathname.slice("/api/gm/".length);
  const queryToken = [...url.searchParams.keys()].some((key) => key.toLowerCase() === "token");
  const site = req.headers["sec-fetch-site"];
  if (!auth.hasSession(req) || queryToken || (site && site !== "same-origin") ||
      ((req.method === "POST" || req.headers.origin !== undefined) && !auth.isWebOrigin(req))) {
    return json(res, 401, { error: "Owner sign-in required." });
  }
  const method = GET.has(route) ? "GET" : POST.has(route) ? "POST" : null;
  if (!method || req.url?.split("?", 1)[0] !== url.pathname) {
    return json(res, 404, { error: "Not found." });
  }
  if (req.method !== method) {
    res.setHeader("allow", method);
    return json(res, 405, { error: "Method not allowed." });
  }
  if (!socketPath && route === "status") return json(res, 200, { state: "disabled" });
  if (!socketPath) return json(res, 503, { error: "Google Messages is disabled." });
  const unavailable = () => {
    if (res.headersSent) res.destroy();
    else if (!res.destroyed) json(res, 503, { error: "Google Messages connector unavailable." });
  };

  try {
    const headers: Record<string, string> = {};
    let body: Buffer | undefined;
    if (method === "POST") {
      const type = req.headers["content-type"]?.split(";", 1)[0]?.trim().toLowerCase();
      if (type !== "application/json" || req.headers["content-encoding"]) {
        return json(res, 415, { error: "Expected application/json." });
      }
      body = await readBody(req, route === "send" ? SEND_LIMIT : JSON_LIMIT);
      if (!body) return json(res, 413, { error: "Request body too large." });
      headers["content-type"] = "application/json";
      headers["content-length"] = String(body.length);
    } else if (route === "media" && req.headers.range) {
      headers.range = req.headers.range;
    }
    if (res.destroyed) return;

    // Never replay a request, even if the connector dies mid-send.
    const upstream = request({
      socketPath,
      path: url.pathname + url.search,
      method,
      headers,
      agent: false,
    }, (reply) => {
      if (route === "media") {
        for (const name of MEDIA_HEADERS) {
          const value = reply.headers[name];
          if (value !== undefined) res.setHeader(name, value);
        }
      }
      res.writeHead(reply.statusCode ?? 502);
      pipeline(reply, res, () => {});
    });
    upstream.on("error", unavailable);
    upstream.setTimeout(120_000, () => upstream.destroy(new Error("Connector timeout")));
    res.once("close", () => upstream.destroy());
    upstream.end(body);
  } catch {
    unavailable();
  }
}

/** Check the entire body before submitting any operation, including chunked uploads. */
async function readBody(req: IncomingMessage, limit: number): Promise<Buffer | undefined> {
  if (Number(req.headers["content-length"]) > limit) return undefined;
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    size += chunk.length;
    if (size > limit) {
      req.resume();
      return undefined;
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks, size);
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status).end(JSON.stringify(body));
}
