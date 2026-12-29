import { closeSync, fstatSync, openSync, readSync } from "node:fs";
import { parentPort, workerData } from "node:worker_threads";
import { getResolvedPDFJS } from "unpdf";

// Reads some pages. Only the parts of the file that they need are loaded.
if (!parentPort) throw new Error("PDF parser requires a worker");
const { path, bytes, from, count } = workerData as {
  path?: string;
  bytes?: Uint8Array;
  from: number;
  count: number;
};
const file = path === undefined ? null : openSync(path, "r");
try {
  const { getDocument, PDFDataRangeTransport } = await getResolvedPDFJS();
  const options = { disableFontFace: true, useSystemFonts: false };
  let task;
  if (file === null)
    task = getDocument({ data: new Uint8Array(bytes!), ...options });
  else {
    const range = new PDFDataRangeTransport(fstatSync(file).size, null);
    range.requestDataRange = (begin: number, end: number) => {
      const part = new Uint8Array(end - begin);
      let done = 0;
      while (done < part.length) {
        const read = readSync(
          file,
          part,
          done,
          part.length - done,
          begin + done,
        );
        if (!read) break;
        done += read;
      }
      range.onDataRange(begin, part);
    };
    task = getDocument({
      range,
      rangeChunkSize: 32768,
      disableAutoFetch: true,
      disableStream: true,
      ...options,
    });
  }
  const document = await task.promise;
  const pages: (string | null)[] = [];
  const last = Math.min(document.numPages, from + count);
  for (let number = from + 1; number <= last; number++)
    try {
      const page = await document.getPage(number);
      const { items } = await page.getTextContent();
      pages.push(
        items
          .map((item) =>
            "str" in item ? item.str + (item.hasEOL ? "\n" : "") : "",
          )
          .join(""),
      );
      page.cleanup();
    } catch {
      // One damaged page does not discard the others.
      pages.push(null);
    }
  parentPort.postMessage({ pages, total: document.numPages });
} catch (error) {
  parentPort.postMessage({
    error:
      error instanceof Error && error.name === "PasswordException"
        ? "encrypted"
        : "unreadable",
  });
} finally {
  if (file !== null) closeSync(file);
}
