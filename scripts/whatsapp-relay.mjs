import { createServer } from "node:http";
import { chmod } from "node:fs/promises";
import { isAbsolute } from "node:path";

const socket = process.argv[2];
if (!socket || !isAbsolute(socket))
  throw new Error("Informe um socket absoluto");
const limit = 2 * 1024 * 1024;
const mode = process.argv[3] ?? "meta";
if (mode !== "meta" && mode !== "teams") throw new Error("Relay desconhecido");
const teamsFilesHost = process.argv[4];
if (
  teamsFilesHost &&
  !/^[a-z0-9]+(?:-my)?\.sharepoint\.com$/.test(teamsFilesHost)
)
  throw new Error("Host SharePoint inválido");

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

function teamsDestination(value, method) {
  if (typeof value !== "string") return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username || url.password || url.hash) return null;
  if (
    method === "GET" &&
    teamsFilesHost &&
    url.origin === "https://" + teamsFilesHost &&
    /\/_layouts\/15\/download\.aspx$/i.test(url.pathname)
  )
    return url;
  if (
    method === "GET" &&
    url.origin === "https://smba.trafficmanager.net" &&
    /^\/(teams|amer|emea|apac)\/v3\/conversations\/[^/]+\/pagedmembers$/.test(
      url.pathname,
    ) &&
    url.search === "?pageSize=21"
  )
    return url;
  if (url.search) return null;
  if (
    method === "GET" &&
    url.href === "https://login.botframework.com/v1/.well-known/keys"
  )
    return url;
  if (
    method === "POST" &&
    url.origin === "https://login.microsoftonline.com" &&
    /^\/[a-f0-9-]{36}\/oauth2\/v2\.0\/token$/.test(url.pathname)
  )
    return url;
  if (
    url.origin === "https://smba.trafficmanager.net" &&
    ((method === "POST" &&
      /^\/(teams|amer|emea|apac)\/v3\/conversations\/[^/]+\/(activities|attachments)$/.test(
        url.pathname,
      )) ||
      (method === "GET" &&
        /^\/(teams|amer|emea|apac)\/v3\/attachments\/[^/]+\/views\/original$/.test(
          url.pathname,
        )))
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
        ...(publicEndpoint ? {} : { Authorization: auth }),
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
