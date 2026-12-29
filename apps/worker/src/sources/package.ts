import type { Readable } from "node:stream";
import yauzl from "yauzl";
import {
  scanLimit,
  scanStream,
  scanWindow,
  type Verdict,
} from "@km/foundation";

const maxEntries = 20000;

// An Office file is a package of compressed files. The scanner only opens the
// package when it receives it whole, so the parts of a larger one are examined
// one by one. What cannot be examined is not considered clean.
export async function scanPackage(
  path: string,
  size: number,
  // Says whether the examination is still wanted.
  advanced: () => boolean = () => true,
  socketPath?: string,
  width = scanWindow,
): Promise<Verdict> {
  const file = await new Promise<yauzl.ZipFile | null>((resolve) =>
    yauzl.open(path, { lazyEntries: true, autoClose: false }, (error, opened) =>
      resolve(error ? null : opened),
    ),
  );
  if (!file) return "unverified";
  try {
    if (file.entryCount > maxEntries) return "unverified";
    let expanded = 0;
    // One term for the whole package, however many parts it has.
    const until = Date.now() + scanLimit + (size / (1024 * 1024)) * 1000;
    for (;;) {
      const entry = await new Promise<yauzl.Entry | null>((resolve, reject) => {
        const settle = (run: () => void) => {
          file.removeAllListeners();
          run();
        };
        file.once("entry", (next: yauzl.Entry) => settle(() => resolve(next)));
        file.once("end", () => settle(() => resolve(null)));
        file.once("error", (error) => settle(() => reject(error)));
        file.readEntry();
      });
      if (!entry) return "clean";
      expanded += entry.uncompressedSize;
      // Media is already compressed, so an honest package grows little.
      if (entry.uncompressedSize > width || expanded > size * 10)
        return "unverified";
      if (!entry.uncompressedSize) {
        // Declares nothing but carries something. Two bytes are an empty part.
        if (entry.compressedSize > 2) return "unverified";
        continue;
      }
      const stream = await new Promise<Readable>((resolve, reject) =>
        file.openReadStream(entry, (error, opened) =>
          error || !opened ? reject(error) : resolve(opened),
        ),
      );
      let problem: unknown;
      stream.once("error", (error) => (problem = error));
      const verdict = await scanStream(
        stream,
        entry.uncompressedSize,
        socketPath,
        Math.max(1000, until - Date.now()),
      );
      stream.destroy();
      if (problem) return "unverified";
      // Out of time is a fact about the file, not about the scanner.
      if (verdict === "pending" && Date.now() >= until) return "unverified";
      if (verdict !== "clean") return verdict;
      if (!advanced()) return "pending";
      if (Date.now() > until) return "unverified";
    }
  } catch {
    return "unverified";
  } finally {
    file.close();
  }
}
