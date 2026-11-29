import { createHash } from "node:crypto";
import { readWithRetry } from "./transport.mjs";

const digest = (text) => createHash("sha256").update(text).digest("hex");
const MAX_BODY = 1024 * 1024;

async function json(response) {
  if (
    !response.ok ||
    !response.body ||
    !/^application\/(?:json|[a-z0-9.+-]+\+json)(?:\s*;|$)/i.test(
      response.headers.get("content-type") ?? "",
    )
  )
    throw new Error("REST representation unavailable");
  const chunks = [];
  let bytes = 0;
  for await (const chunk of response.body) {
    bytes += chunk.byteLength;
    if (bytes > MAX_BODY) throw new Error("REST response exceeds bounds");
    chunks.push(Buffer.from(chunk));
  }
  return JSON.parse(
    new TextDecoder("utf-8", { fatal: true }).decode(Buffer.concat(chunks)),
  );
}

export async function restSource(
  endpoint,
  { mode = "document", request = fetch, continuationPaths = [] } = {},
) {
  const origin = new URL(endpoint);
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(
    origin.hostname,
  );
  if (
    (!["https:"].includes(origin.protocol) &&
      !(loopback && origin.protocol === "http:")) ||
    origin.username ||
    origin.password ||
    origin.hash ||
    !["document", "catalog"].includes(mode)
  )
    throw new Error("Invalid REST source");
  const paths = new Set([origin.pathname]);
  if (!Array.isArray(continuationPaths) || continuationPaths.length > 19)
    throw new Error("Invalid REST continuation configuration");
  for (const path of continuationPaths) {
    if (
      typeof path !== "string" ||
      !path.startsWith("/") ||
      path.startsWith("//") ||
      new URL(path, origin).pathname !== path
    )
      throw new Error("Invalid REST continuation configuration");
    paths.add(path);
  }
  const files = [];
  const contents = new Map();
  const seen = new Set();
  let next = origin.href;
  let revision;
  function add(key, title, content) {
    if (
      typeof key !== "string" ||
      !key.trim() ||
      key.length > 400 ||
      contents.has(key) ||
      typeof title !== "string" ||
      !title.trim() ||
      title.length > 160 ||
      typeof content !== "string" ||
      !content.trim() ||
      content.length > 50000 ||
      files.length >= 150
    )
      throw new Error("Invalid, duplicate or oversized REST record");
    const version = digest(JSON.stringify([title, content]));
    files.push({ remoteKey: key, title, version });
    contents.set(key, content);
  }
  while (next !== null) {
    const url = new URL(next, origin);
    if (
      url.origin !== origin.origin ||
      !paths.has(url.pathname) ||
      url.username ||
      url.password ||
      url.hash ||
      seen.has(url.href) ||
      seen.size >= 20
    )
      throw new Error("Invalid REST continuation");
    seen.add(url.href);
    const payload = await json(
      await readWithRetry(request, url, {
        headers: { Accept: "application/json" },
        credentials: "omit",
      }),
    );
    if (mode === "document") {
      if (!payload || typeof payload !== "object")
        throw new Error("Expected JSON document");
      add("document", "REST JSON", JSON.stringify(payload, null, 2));
      break;
    }
    if (
      !payload ||
      !Array.isArray(payload.items) ||
      typeof payload.revision !== "string" ||
      !payload.revision ||
      payload.revision.length > 512 ||
      (revision !== undefined && payload.revision !== revision) ||
      !(
        payload.next === null ||
        (typeof payload.next === "string" && payload.next.length > 0)
      )
    )
      throw new Error("Incomplete or inconsistent REST catalog");
    revision = payload.revision;
    for (const item of payload.items) add(item?.id, item?.title, item?.text);
    next = payload.next;
  }
  return { files, read: async ({ remoteKey }) => contents.get(remoteKey) };
}
