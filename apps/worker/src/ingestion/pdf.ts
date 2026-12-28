import { parentPort, workerData } from "node:worker_threads";
import { extractText, getDocumentProxy } from "unpdf";

if (!parentPort) throw new Error("PDF parser requires a worker");
try {
  const document = await getDocumentProxy(
    new Uint8Array(workerData as Uint8Array),
    { disableFontFace: true, useSystemFonts: false },
  );
  if (document.numPages > 400) parentPort.postMessage({ error: "too_large" });
  else {
    const result = await extractText(document, { mergePages: false });
    parentPort.postMessage({ text: result.text });
  }
} catch (error) {
  parentPort.postMessage({
    error:
      error instanceof Error && error.name === "PasswordException"
        ? "encrypted"
        : "unreadable",
  });
}
