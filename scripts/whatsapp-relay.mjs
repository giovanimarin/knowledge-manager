import { createServer } from "node:http";
import { chmod } from "node:fs/promises";
import { isAbsolute } from "node:path";

const socket = process.argv[2];
if (!socket || !isAbsolute(socket))
  throw new Error("Informe um socket absoluto");
const limit = 2 * 1024 * 1024;

export function metaDestination(value, method) {
  if (typeof value !== "string") return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.hash) return null;
  if (
    url.origin === "https://graph.facebook.com" &&
    ((method === "GET" &&
      /^\/v\d{2}\.0\/\d{1,32}(?:\/(phone_numbers|message_templates))?$/.test(
        url.pathname,
      )) ||
      (method === "POST" &&
        /^\/v\d{2}\.0\/\d{1,32}\/(messages|media)$/.test(url.pathname) &&
        !url.search))
  )
    return url;
  if (
    method === "GET" &&
    url.origin === "https://lookaside.fbsbx.com" &&
    url.pathname.startsWith("/whatsapp_business/attachments/")
  )
    return url;
  return null;
}

const server = createServer(async (incoming, outgoing) => {
  outgoing.setHeader("Cache-Control", "no-store");
  const url = metaDestination(
    incoming.headers["x-km-meta-url"],
    incoming.method,
  );
  const auth = incoming.headers.authorization;
  if (
    incoming.url !== "/" ||
    !url ||
    typeof auth !== "string" ||
    !/^Bearer [^ ]+$/.test(auth)
  ) {
    outgoing.writeHead(403).end();
    return;
  }
  const abort = new AbortController();
  outgoing.on("close", () => abort.abort());
  try {
    const parts = [];
    let size = 0;
    for await (const chunk of incoming) {
      size += chunk.length;
      if (size > limit) {
        outgoing.writeHead(413).end();
        return;
      }
      parts.push(chunk);
    }
    const response = await fetch(url, {
      method: incoming.method,
      headers: {
        Authorization: auth,
        "Content-Type": incoming.headers["content-type"] ?? "",
      },
      ...(incoming.method === "POST" ? { body: Buffer.concat(parts) } : {}),
      redirect: "error",
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(8000)]),
    });
    const chunks = [];
    size = 0;
    for await (const chunk of response.body ?? []) {
      size += chunk.length;
      if (size > limit) {
        outgoing.writeHead(502).end();
        return;
      }
      chunks.push(chunk);
    }
    outgoing
      .writeHead(response.status, {
        "Content-Type": response.headers.get("content-type") ?? "",
      })
      .end(Buffer.concat(chunks));
  } catch {
    if (!outgoing.headersSent) outgoing.writeHead(502).end();
    else outgoing.destroy();
  }
});

server.listen(socket, async () => {
  try {
    await chmod(socket, 0o660);
  } catch {
    server.close();
    process.exitCode = 1;
  }
});
