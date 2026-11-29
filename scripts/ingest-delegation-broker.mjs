import { createServer } from "node:http";
import { chmod, lstat } from "node:fs/promises";
import { dirname, isAbsolute } from "node:path";
import { delegationBroker, readPolicy } from "./ingestion/delegation.mjs";

const [socket, policy] = process.argv.slice(2);
if (!socket || !policy || !isAbsolute(socket) || !isAbsolute(policy))
  throw new Error("Absolute socket and delegation policy paths required");
const directory = await lstat(dirname(socket));
if (
  !directory.isDirectory() ||
  directory.uid !== process.getuid() ||
  directory.mode & 0o027
)
  throw new Error(
    "Broker socket directory must be private and owner-controlled",
  );

// No socket has world access during startup, before its final mode is applied.
process.umask(0o007);
const lease = delegationBroker({ policy: () => readPolicy(policy) });
let busy = 0;
const server = createServer(async (req, res) => {
  if (req.method !== "POST" || req.url !== "/lease")
    return void res.writeHead(404).end();
  if (busy >= 16) return void res.writeHead(503).end();
  busy++;
  try {
    const parts = [];
    let size = 0;
    for await (const part of req) {
      if ((size += part.length) > 8192)
        throw new Error("Delegation request too large");
      parts.push(part);
    }
    const result = await lease(
      JSON.parse(Buffer.concat(parts).toString("utf8")),
    );
    res
      .writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
      })
      .end(JSON.stringify(result));
  } catch {
    res.writeHead(403).end();
  } finally {
    busy--;
  }
});
server.requestTimeout = 2000;
server.listen(
  socket,
  () => void chmod(socket, 0o660).catch(() => process.exit(1)),
);
process.once("SIGINT", () => server.close());
process.once("SIGTERM", () => server.close());
