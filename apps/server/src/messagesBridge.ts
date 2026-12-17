import { request, type IncomingMessage, type ServerResponse } from "node:http";
import { pipeline } from "node:stream";

/** The phone has its own device key. Never forward Josh OS sessions or arbitrary URLs. */
export async function messagesRoute(req: IncomingMessage, res: ServerResponse, port?: number): Promise<void> {
  res.setHeader("cache-control", "no-store");
  res.setHeader("x-content-type-options", "nosniff");
  function fail(status: number, state: string) {
    res.writeHead(status, { "content-type": "application/json" }).end(JSON.stringify({ state }));
  }
  const probe = req.url === "/v1/healthz" && req.method === "GET";
  const phone = req.method === "POST" && (req.url === "/v1/pair" || req.url === "/v1/messages");
  if (!port || (!probe && !phone) || req.headers.origin !== undefined) return fail(404, "invalid");
  const authorization = req.headers.authorization ?? "";
  const chunks: Buffer[] = [];
  let size = 0;
  if (phone) {
    if (!/^Bearer [a-fA-F0-9]{64}$/.test(authorization)) return fail(401, "denied");
    for await (const chunk of req.iterator({ destroyOnReturn: false })) {
      size += chunk.length;
      if (size > 512 * 1024) return fail(413, "invalid");
      chunks.push(chunk);
    }
  }
  if (res.destroyed) return;

  // One attempt only. A dropped response may follow a successful send.
  const upstream = request({
    hostname: "127.0.0.1",
    port,
    method: req.method,
    path: probe ? "/healthz" : req.url,
    headers: probe ? {} : { authorization, "content-type": "application/json", "content-length": size },
    signal: AbortSignal.timeout(probe ? 2_000 : 32_000),
  }, (reply) => {
    const media = reply.headers["content-type"] === "application/octet-stream";
    res.writeHead(reply.statusCode ?? 503, {
      "content-type": media ? "application/octet-stream" : "application/json",
    });
    pipeline(reply, res, () => upstream.destroy());
  });
  res.once("close", () => upstream.destroy());
  upstream.on("error", () => {
    if (!res.headersSent && !res.destroyed) fail(503, "unavailable");
    else res.destroy();
  });
  upstream.end(Buffer.concat(chunks, size));
}
