import { createConnection } from "node:net";

export type ScanResult = "pending" | "clean" | "rejected";

// A private ClamAV socket is configured by the operator. Missing or invalid
// verdicts leave the attachment quarantined. Nothing is sent to a hosted API.
export function scanAttachment(
  bytes: Buffer,
  socketPath = process.env.KM_CLAMD_SOCKET,
): Promise<ScanResult> {
  if (!socketPath) return Promise.resolve("pending");
  return new Promise((resolve) => {
    const socket = createConnection(socketPath);
    let reply = "";
    const complete = (result: ScanResult) => {
      socket.destroy();
      resolve(result);
    };
    socket.setTimeout(20000, () => complete("pending"));
    socket.on("error", () => complete("pending"));
    socket.on("end", () => complete("pending"));
    socket.on("connect", () => {
      const length = Buffer.alloc(4);
      length.writeUInt32BE(bytes.length);
      socket.write(
        Buffer.concat([
          Buffer.from("zINSTREAM\0"),
          length,
          bytes,
          Buffer.alloc(4),
        ]),
      );
    });
    socket.on("data", (chunk) => {
      reply += chunk.toString("utf8");
      if (reply.length > 1024) complete("pending");
      if (!reply.endsWith("\0")) return;
      if (reply === "stream: OK\0") complete("clean");
      else if (reply.startsWith("stream: ") && reply.endsWith(" FOUND\0"))
        complete("rejected");
      else complete("pending");
    });
  });
}
