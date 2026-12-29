import { createHash, type Hash } from "node:crypto";
import { createReadStream } from "node:fs";
import { createConnection } from "node:net";

export type ScanResult = "pending" | "clean" | "rejected";

// The scanner cannot open more than 2 GB at once. A larger file is checked in
// windows that overlap, so nothing hides on the border between two of them.
export const scanWindow = 1900 * 1024 * 1024;
// Longer than the time the scanner gives itself, so its answer always arrives
// and a file that keeps it busy is not examined again and again.
export const scanLimit = 930000;
const overlap = 64 * 1024 * 1024;
// Without its beginning, a piece of a PDF would be examined as loose bytes and
// what is compressed in it would stay closed.
const pdfStart = Buffer.from("%PDF-1.7\n1 0 obj\n<<>>\nendobj\n");

export function windows(size: number, width = scanWindow, shared = overlap) {
  const list = [];
  for (let start = 0; ; start += width - shared) {
    list.push({ start, end: Math.min(size, start + width) });
    if (start + width >= size) return list;
  }
}

// The scanner gave up before examining everything, which is not an infection
// and is not a clean file either.
export type Verdict = ScanResult | "unverified";

// A private ClamAV socket is configured by the operator. Missing or invalid
// verdicts leave the attachment quarantined. Nothing is sent to a hosted API.
export function scanStream(
  content: AsyncIterable<Buffer> | Iterable<Buffer>,
  size: number,
  socketPath = process.env.KM_CLAMD_SOCKET,
  patience = scanLimit,
): Promise<Verdict> {
  if (!socketPath) return Promise.resolve("pending");
  return new Promise((resolve) => {
    const socket = createConnection(socketPath);
    let reply = "";
    let finished = false;
    let release = () => {};
    const complete = (result: Verdict) => {
      finished = true;
      release();
      socket.destroy();
      resolve(result);
    };
    // The verdict comes after the whole content is examined.
    socket.setTimeout(patience + (size / (1024 * 1024)) * 1000, () =>
      complete("pending"),
    );
    socket.on("error", () => complete("pending"));
    socket.on("end", () => complete("pending"));
    socket.on("drain", () => release());
    socket.on("connect", () => {
      void (async () => {
        socket.write("zINSTREAM\0");
        for await (const part of content) {
          if (finished) return;
          const length = Buffer.alloc(4);
          length.writeUInt32BE(part.length);
          socket.write(length);
          if (!socket.write(part) && !finished)
            await new Promise<void>((next) => (release = next));
        }
        if (!finished) socket.write(Buffer.alloc(4));
      })().catch(() => complete("pending"));
    });
    socket.on("data", (chunk) => {
      reply += chunk.toString("utf8");
      if (reply.length > 1024) return complete("pending");
      if (!reply.endsWith("\0")) return;
      if (reply === "stream: OK\0") complete("clean");
      else if (reply.startsWith("stream: Heuristics.Limits.Exceeded"))
        complete("unverified");
      else if (reply.startsWith("stream: ") && reply.endsWith(" FOUND\0"))
        complete("rejected");
      else complete("pending");
    });
  });
}

export async function scanAttachment(
  bytes: Buffer,
  socketPath?: string,
): Promise<ScanResult> {
  const verdict = await scanStream([bytes], bytes.length, socketPath, 20000);
  return verdict === "unverified" ? "rejected" : verdict;
}

// Checks a stored file of any size. The digest comes from the same reading.
export async function scanFile(
  path: string,
  size: number,
  advanced: (done: number) => void = () => {},
  socketPath?: string,
  width = scanWindow,
): Promise<{ result: Verdict; sha256: string }> {
  const hash = createHash("sha256");
  let hashed = 0;
  let pdf = false;
  async function* part(start: number, end: number, digest: Hash) {
    let at = start;
    if (start && pdf) yield pdfStart;
    for await (const chunk of createReadStream(path, {
      start,
      end: end - 1,
      highWaterMark: 1024 * 1024,
    }) as AsyncIterable<Buffer>) {
      if (at === 0) pdf = chunk.subarray(0, 1024).includes("%PDF-");
      // The shared border is read twice and counted once.
      if (at + chunk.length > hashed) {
        digest.update(chunk.subarray(Math.max(0, hashed - at)));
        hashed = at + chunk.length;
        advanced(hashed);
      }
      at += chunk.length;
      yield chunk;
    }
  }
  for (const { start, end } of windows(
    size,
    width,
    Math.min(overlap, Math.floor(width / 4)),
  )) {
    const result = await scanStream(
      part(start, end, hash),
      end - start,
      socketPath,
    );
    if (result !== "clean") return { result, sha256: "" };
  }
  if (hashed !== size) return { result: "pending", sha256: "" };
  return { result: "clean", sha256: hash.digest("hex") };
}
