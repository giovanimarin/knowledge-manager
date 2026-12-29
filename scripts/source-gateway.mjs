import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const name = "[A-Za-z0-9._-]+";
const sha = "[0-9a-f]{40}";
export const routes = [
  {
    method: "GET",
    path: new RegExp(
      `^/github(/repos/${name}/${name}(?:/commits/[^/]+|/git/trees/${sha}|/git/blobs/${sha})?)$`,
    ),
    origin: "https://api.github.com",
    query: ["recursive"],
    key: true,
  },
  {
    method: "GET",
    path: new RegExp(`^/github-raw(/${name}/${name}/${sha}/.+)$`),
    origin: "https://raw.githubusercontent.com",
    query: [],
    key: false,
  },
  {
    method: "GET",
    path: /^\/gcs(\/storage\/v1\/b\/[a-z0-9._-]+\/o(?:\/[^/]+)?)$/,
    origin: "https://storage.googleapis.com",
    query: ["maxResults", "fields", "prefix", "pageToken", "alt", "generation"],
    key: true,
  },
  {
    method: "GET",
    path: /^\/drive(\/drive\/v3\/files(?:\/[A-Za-z0-9_-]+(?:\/export)?)?)$/,
    origin: "https://www.googleapis.com",
    query: [
      "q",
      "fields",
      "pageSize",
      "pageToken",
      "supportsAllDrives",
      "includeItemsFromAllDrives",
      "alt",
      "mimeType",
    ],
    key: true,
  },
  {
    method: "POST",
    path: /^\/google(-token)$/,
    origin: "https://oauth2.googleapis.com",
    target: "/token",
    query: [],
    key: false,
  },
];

const returned = [
  "content-type",
  "retry-after",
  "x-ratelimit-remaining",
  "x-ratelimit-reset",
];
const maxResponse = 32 * 1024 * 1024;

const pause = 55000;

// Content of a file, which may have any size. The other answers are lists.
const isContent = (url) =>
  /^\/github(-raw\/|\/repos\/[^/]+\/[^/]+\/git\/blobs\/)/.test(url) ||
  /^\/drive\/.+\/export\?/.test(url) ||
  /^\/(gcs|drive)\/.+[?&]alt=media(&|$)/.test(url);

// Resolves a request to one fixed address, or to nothing.
export function destination(method, url, table = routes) {
  let parsed;
  try {
    parsed = new URL(url, "http://gateway");
  } catch {
    return null;
  }
  const raw = url.split("?", 1)[0];
  // A path that changes when normalized is an attempt to leave its route.
  if (parsed.pathname !== raw || /%2e%2e(%2f|$)|%2f%2e%2e/i.test(raw))
    return null;
  for (const route of table) {
    const match = route.path.exec(raw);
    if (!match || route.method !== method) continue;
    for (const key of parsed.searchParams.keys())
      if (!route.query.includes(key)) return null;
    return {
      url: route.origin + (route.target ?? match[1]) + parsed.search,
      key: route.key,
    };
  }
  return null;
}

export function gateway(table = routes, request = fetch) {
  return createServer(async (incoming, outgoing) => {
    const refuse = (status) => {
      if (!outgoing.headersSent) outgoing.writeHead(status);
      outgoing.end();
    };
    if (incoming.url === "/healthz") return refuse(204);
    const target = destination(incoming.method, incoming.url ?? "", table);
    if (!target) return refuse(404);
    const controller = new AbortController();
    outgoing.once("close", () => controller.abort());
    const file = isContent(incoming.url);
    // A list has a total time. A file only ends when no data moves.
    let timer = setTimeout(() => controller.abort(), pause);
    const moved = () => {
      if (!file) return;
      clearTimeout(timer);
      timer = setTimeout(() => controller.abort(), pause);
    };
    try {
      const chunks = [];
      let received = 0;
      for await (const chunk of incoming) {
        received += chunk.length;
        if (received > 16384) return refuse(413);
        chunks.push(chunk);
      }
      const headers = { "User-Agent": "knowledge-source-reader" };
      for (const header of [
        "accept",
        "content-type",
        ...(target.key ? ["authorization"] : []),
      ])
        if (incoming.headers[header])
          headers[header] = incoming.headers[header];
      const upstream = await request(target.url, {
        method: incoming.method,
        headers,
        ...(incoming.method === "POST" ? { body: Buffer.concat(chunks) } : {}),
        // A redirect is reported and never followed.
        redirect: "manual",
        signal: controller.signal,
      });
      const forwarded = { "Cache-Control": "no-store" };
      for (const header of returned) {
        const value = upstream.headers.get(header);
        if (value) forwarded[header] = value;
      }
      outgoing.writeHead(upstream.status, forwarded);
      let size = 0;
      for await (const chunk of upstream.body ?? []) {
        moved();
        size += chunk.length;
        // Ending abruptly tells the reader that the content is incomplete.
        if (!file && size > maxResponse) return void outgoing.destroy();
        if (!outgoing.write(chunk))
          await new Promise((resolve) => {
            outgoing.once("drain", resolve);
            outgoing.once("close", resolve);
          });
        moved();
      }
      outgoing.end();
    } catch {
      if (outgoing.headersSent) outgoing.destroy();
      else refuse(502);
    } finally {
      clearTimeout(timer);
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const server = gateway();
  server.listen(3080, "0.0.0.0");
  process.once("SIGTERM", () => {
    server.close();
    server.closeAllConnections();
  });
}
