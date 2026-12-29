// A stand-in for the antivirus in disposable tests. Everything is clean.
//   node scripts/fake-scanner.mjs SOCKET
import { chmodSync } from "node:fs";
import { createServer } from "node:net";

const socket = process.argv[2];
createServer((connection) => {
  let tail = Buffer.alloc(0);
  connection.on("error", () => {});
  connection.on("data", (part) => {
    tail = Buffer.concat([tail, part]).subarray(-4);
    // The content ends with a block of size zero.
    if (tail.equals(Buffer.alloc(4))) connection.end("stream: OK\0");
  });
}).listen(socket, () => chmodSync(socket, 0o666));
