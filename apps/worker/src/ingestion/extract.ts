import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { Worker } from "node:worker_threads";
import { unzipSync } from "fflate";
import { SaxesParser } from "saxes";
import {
  maxSourceFile,
  nativeExtract,
  storagePath,
  uuid,
} from "@km/foundation";
import {
  joinParts,
  markdownParts,
  normalize,
  transcriptParts,
  type Part,
} from "./sections.js";
import type { Block } from "./segments.js";

export type ExtractProblem =
  "encrypted" | "no_text" | "too_large" | "unreadable";

// Carries only a code, so nothing of the file reaches a log or a screen.
export class ExtractError extends Error {
  constructor(readonly code: ExtractProblem) {
    super(code);
  }
}

export type Attachment = {
  id: string;
  filename: string;
  content_type: string;
  bytes: Buffer | null;
  digest: string;
};

function officeFiles(bytes: Buffer) {
  let size = 0,
    count = 0;
  return unzipSync(bytes, {
    filter(file) {
      if (++count > 512 || (size += file.originalSize) > 32 * 1024 * 1024)
        throw new Error("Archive exceeds bounds");
      return /^(word\/document\.xml|ppt\/slides\/slide\d+\.xml|xl\/(?:sharedStrings\.xml|worksheets\/sheet\d+\.xml))$/.test(
        file.name,
      );
    },
  });
}
const decoder = () => new TextDecoder("utf-8", { fatal: true });
function xmlLines(data: Uint8Array, boundary: string, valueTag: string) {
  const parser = new SaxesParser({ xmlns: true });
  const rows: string[] = [];
  let line = "",
    inside = false;
  parser.on("doctype", () => {
    throw new Error("Document type unsupported");
  });
  parser.on("opentag", (tag) => {
    if (tag.local === valueTag) inside = true;
  });
  parser.on("text", (text) => {
    if (inside) line += text;
  });
  parser.on("closetag", (tag) => {
    if (tag.local === valueTag) inside = false;
    if (tag.local === boundary) {
      rows.push(line);
      line = "";
    }
  });
  parser.write(decoder().decode(data)).close();
  return rows;
}
function spreadsheet(data: Uint8Array, dictionary: string[]) {
  const parser = new SaxesParser({ xmlns: true });
  const rows: string[] = [];
  let row: string[] = [],
    cell = "",
    kind = "",
    inside = false;
  parser.on("doctype", () => {
    throw new Error("Document type unsupported");
  });
  parser.on("opentag", (tag) => {
    if (tag.local === "c") {
      kind =
        Object.values(tag.attributes).find((value) => value.local === "t")
          ?.value ?? "";
      cell = "";
    }
    if (tag.local === "v" || tag.local === "t") inside = true;
  });
  parser.on("text", (text) => {
    if (inside) cell += text;
  });
  parser.on("closetag", (tag) => {
    if (tag.local === "v" || tag.local === "t") inside = false;
    if (tag.local === "c")
      row.push(kind === "s" ? (dictionary[Number(cell)] ?? "") : cell);
    if (tag.local === "row") {
      rows.push(row.join(" | "));
      row = [];
    }
  });
  parser.write(decoder().decode(data)).close();
  return rows;
}

function pdf(bytes: Buffer): Promise<string[]> {
  // The parser runs apart, with its own memory and time limits.
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL("./pdf.js", import.meta.url), {
      workerData: new Uint8Array(bytes),
      resourceLimits: { maxOldGenerationSizeMb: 384 },
      stdout: true,
      stderr: true,
    });
    const finish = (
      text?: string[],
      problem: ExtractProblem = "unreadable",
    ) => {
      clearTimeout(timer);
      void worker.terminate();
      if (text === undefined) reject(new ExtractError(problem));
      else resolve(text);
    };
    const timer = setTimeout(() => finish(undefined, "too_large"), 30000);
    worker.once(
      "message",
      (response: { text?: string[]; error?: ExtractProblem }) =>
        finish(response.text, response.error),
    );
    worker.once("error", () => finish());
    worker.once("exit", () => finish());
  });
}

const imageTypes = new Set(["png", "jpeg", "jpg", "webp", "gif"]);
const markdown = new Set(["md", "mdx", "markdown"]);
const readable = new Set([
  ...markdown,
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

async function pdfWithOcr(bytes: Buffer) {
  const pages = await pdf(bytes);
  const missing = pages.flatMap((text, index) =>
    text.trim() ? [] : [index + 1],
  );
  // Without a character reader, the pages that have text are still useful.
  const readable = missing.length < pages.length;
  if (!missing.length) return { pages, unread: 0 };
  if (!process.env.KM_INGEST_OCR_SOCKET || missing.length > 12) {
    if (!readable) throw new ExtractError("no_text");
    return { pages, unread: missing.length };
  }
  const result = JSON.parse(
    (await nativeExtract(bytes, "pdf", missing)).toString("utf8"),
  ) as { pages?: unknown };
  if (
    !Array.isArray(result?.pages) ||
    result.pages.length !== missing.length ||
    !result.pages.every((text) => typeof text === "string")
  )
    throw new Error("Invalid PDF OCR response");
  for (const [index, page] of missing.entries())
    pages[page - 1] = result.pages[index] as string;
  // A page the character reader could not read is still reported.
  return { pages, unread: pages.filter((text) => !text.trim()).length };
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
  const bytes =
    file.bytes ??
    (await readFile(join(storagePath(), "objects", tenant, file.id)));
  if (
    bytes.length > maxSourceFile ||
    createHash("sha256").update(bytes).digest("hex") !== file.digest
  )
    throw new Error("Attachment integrity mismatch");
  let text = "";
  let parts: Part[] | undefined;
  let unread = 0;
  if (ext === "pdf") {
    const result = await pdfWithOcr(bytes);
    unread = result.unread;
    parts = result.pages.map((page, index) => ({
      label: ["Página " + (index + 1)],
      text: page,
    }));
  } else if (imageTypes.has(ext)) text = await ocrText(bytes);
  else if (["docx", "xlsx", "pptx"].includes(ext) || legacyOffice.has(ext)) {
    const modern = legacyOffice.get(ext);
    const entries = officeFiles(
      modern ? await nativeExtract(bytes, ext) : bytes,
    );
    ext = modern ?? ext;
    if (ext === "docx") {
      if (!entries["word/document.xml"])
        throw new Error("Missing document body");
      text = xmlLines(entries["word/document.xml"], "p", "t").join("\n");
    } else if (ext === "xlsx") {
      const dictionary = entries["xl/sharedStrings.xml"]
        ? xmlLines(entries["xl/sharedStrings.xml"], "si", "t")
        : [];
      const sheets = Object.keys(entries)
        .filter((key) => key.startsWith("xl/worksheets/"))
        .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
      text = sheets
        .flatMap((key) => spreadsheet(entries[key]!, dictionary))
        .join("\n");
    } else {
      const slides = Object.keys(entries)
        .filter((key) => key.startsWith("ppt/slides/"))
        .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
      text = slides
        .flatMap((key) => xmlLines(entries[key]!, "p", "t"))
        .join("\n");
    }
  } else {
    try {
      text = decoder().decode(bytes);
    } catch {
      throw new ExtractError("unreadable");
    }
    if (markdown.has(ext)) parts = markdownParts(text);
    if (ext === "vtt" || ext === "srt") parts = transcriptParts(text);
  }
  const joined = parts
    ? joinParts(parts)
    : { text: normalize(text), marks: [] };
  if (joined.text.includes("\0")) throw new ExtractError("unreadable");
  if (joined.text.length > 800000) throw new ExtractError("too_large");
  return {
    id: file.id,
    unread,
    text: joined.text,
    marks: joined.marks,
    kind: ext === "csv" || ext === "xlsx" ? "table" : "attachment",
  };
}
