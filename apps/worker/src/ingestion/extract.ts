import { createHash } from "node:crypto";
import { readFile, stat } from "node:fs/promises";
import { join } from "node:path";
import { nativeExtract, storagePath, uuid } from "@km/foundation";
import { ExtractError, readPieces, type Input } from "./read.js";
import { joinParts, type Part } from "./sections.js";
import type { Block } from "./segments.js";

export { ExtractError } from "./read.js";

// Attachments of Wiki documents, which are small. Files sent as knowledge are
// read in slices, see readings.ts.
const maxAttachment = 20 * 1024 * 1024;

export type Attachment = {
  id: string;
  filename: string;
  content_type: string;
  bytes: Buffer | null;
  digest: string;
};

const imageTypes = new Set(["png", "jpeg", "jpg", "webp", "gif"]);
const readable = new Set([
  "md",
  "mdx",
  "markdown",
  "txt",
  "rst",
  "adoc",
  "csv",
  "pdf",
  "docx",
  "xlsx",
  "pptx",
  "vtt",
  "srt",
]);
const legacyOffice = new Map([
  ["doc", "docx"],
  ["xls", "xlsx"],
  ["ppt", "pptx"],
]);
async function ocrText(bytes: Buffer) {
  const value = JSON.parse(
    (await nativeExtract(bytes, "ocr")).toString("utf8"),
  ) as { text?: unknown };
  if (typeof value?.text !== "string") throw new Error("Invalid OCR response");
  return value.text;
}

async function readWithPages(bytes: Buffer) {
  const pages: string[] = [];
  let recognized = false;
  for await (const piece of readPieces("pdf", { bytes })) {
    pages.push(...piece.parts.map(({ text }) => text));
    recognized ||= !!piece.recognized;
    if (pages.length > 2000) throw new ExtractError("too_large");
  }
  const unread = pages.filter((text) => !text.trim()).length;
  // Without a character reader, the pages that have text are still useful.
  if (unread === pages.length && !recognized) throw new ExtractError("no_text");
  return { pages, unread };
}

export type Extracted = Block & { unread: number };
export async function extract(
  file: Attachment,
  tenant: string,
): Promise<Extracted | null> {
  let ext = file.filename.split(".").at(-1)?.toLowerCase();
  if (
    !ext ||
    (!imageTypes.has(ext) && !legacyOffice.has(ext) && !readable.has(ext))
  )
    return null;
  if (!uuid.test(tenant) || !uuid.test(file.id))
    throw new Error("Invalid attachment reference");
  const path = () => join(storagePath(), "objects", tenant, file.id);
  if ((file.bytes?.length ?? (await stat(path())).size) > maxAttachment)
    throw new ExtractError("too_large");
  const bytes = file.bytes ?? (await readFile(path()));
  if (createHash("sha256").update(bytes).digest("hex") !== file.digest)
    throw new Error("Attachment integrity mismatch");
  const parts: Part[] = [];
  let unread = 0;
  if (ext === "pdf") {
    const result = await readWithPages(bytes);
    unread = result.unread;
    for (const [index, text] of result.pages.entries())
      parts.push({ label: ["Página " + (index + 1)], text });
  } else if (imageTypes.has(ext)) parts.push({ text: await ocrText(bytes) });
  else {
    const modern = legacyOffice.get(ext);
    const input: Input = {
      bytes: modern ? await nativeExtract(bytes, ext) : bytes,
    };
    ext = modern ?? ext;
    let length = 0;
    for await (const piece of readPieces(ext, input)) {
      parts.push(...piece.parts);
      length += piece.parts.reduce((size, { text }) => size + text.length, 0);
      if (length > 800000) throw new ExtractError("too_large");
    }
  }
  const { text, marks } = joinParts(parts);
  if (text.includes("\0")) throw new ExtractError("unreadable");
  if (text.length > 800000) throw new ExtractError("too_large");
  return {
    id: file.id,
    unread,
    text,
    marks,
    kind: ext === "csv" || ext === "xlsx" ? "table" : "attachment",
  };
}
