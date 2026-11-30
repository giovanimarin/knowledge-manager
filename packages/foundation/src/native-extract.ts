import { request } from "node:http";

export function nativeExtract(
  bytes: Buffer,
  format: string,
  pages?: number[],
): Promise<Buffer> {
  const socketPath = process.env.KM_INGEST_OCR_SOCKET;
  if (!socketPath) throw new Error("OCR endpoint unavailable");
  return new Promise((resolve, reject) => {
    const req = request(
      {
        socketPath,
        path: "/" + format,
        method: "POST",
        headers: {
          "Content-Type": "application/octet-stream",
          "Content-Length": bytes.length,
          ...(pages ? { "X-KM-OCR-Pages": pages.join(",") } : {}),
        },
        signal: AbortSignal.timeout(24000),
      },
      (response) => {
        if (response.statusCode !== 200) {
          response.resume();
          reject(new Error("OCR failed"));
          return;
        }
        const parts: Buffer[] = [];
        let size = 0;
        response.on("data", (chunk: Buffer) => {
          size += chunk.length;
          if (size > 8 * 1024 * 1024)
            response.destroy(new Error("OCR response exceeds bounds"));
          else parts.push(chunk);
        });
        response.on("error", reject);
        response.on("end", () => resolve(Buffer.concat(parts)));
      },
    );
    req.on("error", reject);
    req.end(bytes);
  });
}
