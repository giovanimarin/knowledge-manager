import { chmod, rm } from "node:fs/promises";
import { createServer, request } from "node:http";
import { providerAllows } from "./ingestion/private-provider.mjs";

const [socket, broker] = process.argv.slice(2);
if (!socket?.startsWith("/") || !broker?.startsWith("/") || socket === broker)
  throw new Error(
    "Provide independent absolute verification and broker sockets",
  );

function lease(body) {
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath: broker,
        path: "/lease",
        method: "POST",
        signal: AbortSignal.timeout(1200),
        headers: {
          "Content-Type": "application/json",
          "Content-Length": Buffer.byteLength(body),
        },
      },
      async (res) => {
        try {
          if (res.statusCode !== 200) throw new Error("Delegation unavailable");
          resolve(JSON.parse(await bounded(res, 16384)));
        } catch (error) {
          reject(error);
        }
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}
async function bounded(stream, limit) {
  let size = 0;
  const parts = [];
  for await (const part of stream) {
    if ((size += part.length) > limit)
      throw new Error("Request exceeds bounds");
    parts.push(part);
  }
  return Buffer.concat(parts).toString("utf8");
}
let busy = 0;
const server = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/verify")
    return void res.writeHead(404).end();
  if (busy >= 16) return void res.writeHead(503).end();
  busy++;
  try {
    const body = await bounded(req, 8192);
    const { scope, challenge } = JSON.parse(body);
    if (!scope || typeof challenge !== "string")
      throw new Error("Invalid proof challenge");
    const delegate = await lease(body);
    if (
      delegate.challenge !== challenge ||
      !delegate.scope ||
      !Object.entries(scope).every(
        ([key, value]) => delegate.scope[key] === value,
      ) ||
      !/^[a-zA-Z0-9_.:-]{1,160}$/.test(delegate.lease ?? "") ||
      !(await providerAllows(scope, delegate))
    )
      return void res.writeHead(403).end();
    const until = Math.min(Date.now() + 10000, delegate.expiresAt);
    if (until <= Date.now()) return void res.writeHead(403).end();
    res
      .writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      })
      .end(
        JSON.stringify({
          allowed: true,
          scope,
          challenge,
          lease: delegate.lease,
          until,
        }),
      );
  } catch {
    res.writeHead(403).end();
  } finally {
    busy--;
  }
});
server.requestTimeout = 4000;
server.listen(
  socket,
  () => void chmod(socket, 0o660).catch(() => process.exit(1)),
);
function stop() {
  server.close(
    () => void rm(socket, { force: true }).finally(() => process.exit()),
  );
}
process.once("SIGINT", stop);
process.once("SIGTERM", stop);
