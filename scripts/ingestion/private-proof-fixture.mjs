import { chmod, readFile } from "node:fs/promises";
import { createServer } from "node:http";

const [socket, fixture] = process.argv.slice(2);
const server = createServer(async (req, res) => {
  try {
    const parts = [];
    for await (const part of req) parts.push(part);
    const { scope, challenge } = JSON.parse(Buffer.concat(parts).toString());
    const { scope: expected, mode } = JSON.parse(
      await readFile(fixture, "utf8"),
    );
    if (
      !expected ||
      !Object.entries(expected).every(([key, value]) => scope[key] === value) ||
      req.url !== "/verify" ||
      req.method !== "POST"
    )
      return void res.writeHead(403).end();
    if (mode === "denied") return void res.writeHead(403).end();
    if (mode === "broken") return void res.destroy();
    const now = Date.now();
    res.end(
      JSON.stringify({
        allowed: true,
        scope: mode === "wrong-epoch" ? { ...scope, policy: "wrong" } : scope,
        challenge: mode === "replay" ? "old" : challenge,
        lease: "synthetic-lease",
        until: mode === "expired" ? now - 1 : now + 4000,
      }),
    );
  } catch {
    res.writeHead(403).end();
  }
});
server.listen(socket, () => void chmod(socket, 0o660));
