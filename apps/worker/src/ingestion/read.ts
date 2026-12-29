import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { Readable } from "node:stream";
import { Worker } from "node:worker_threads";
import { SaxesParser } from "saxes";
import yauzl from "yauzl";
import { nativeExtract } from "@km/foundation";
import {
  joinParts,
  markdownReader,
  transcriptParts,
  type Part,
} from "./sections.js";
import type { Block } from "./segments.js";

export type ReadProblem = "encrypted" | "no_text" | "too_large" | "unreadable";

// Carries only a code, so nothing of the file reaches a log or a screen.
export class ExtractError extends Error {
  constructor(readonly code: ReadProblem) {
    super(code);
  }
}

// A stored file is read by its path and never loaded whole.
export type Input = { path: string } | { bytes: Buffer };

export type Piece = {
  parts: Part[];
  done: number;
  total: number;
  unread?: number;
  // The reading may continue from here without the earlier parts.
  position?: number;
  // A character reader was used for pages that are only an image.
  recognized?: boolean;
};

const pageBlock = 50;
const maxRecognized = 20 * 1024 * 1024;
const textStep = 1024 * 1024;
export const sliceSize = 200000;

const sizeOf = async (input: Input) =>
  "bytes" in input ? input.bytes.length : (await stat(input.path)).size;

function pages(input: Input, from: number) {
  // The parser runs apart, with its own memory and time limits.
  return new Promise<{ pages: (string | null)[]; total: number }>(
    (resolve, reject) => {
      const worker = new Worker(new URL("./pdf.js", import.meta.url), {
        workerData: {
          ...("bytes" in input
            ? { bytes: new Uint8Array(input.bytes) }
            : { path: input.path }),
          from,
          count: pageBlock,
        },
        resourceLimits: { maxOldGenerationSizeMb: 768 },
        stdout: true,
        stderr: true,
      });
      const finish = (settle: () => void) => {
        clearTimeout(timer);
        void worker.terminate();
        settle();
      };
      const fail = (code: ReadProblem) => () => reject(new ExtractError(code));
      const timer = setTimeout(() => finish(fail("too_large")), 180000);
      worker.once(
        "message",
        (
          answer: { pages: (string | null)[]; total: number } & {
            error?: ReadProblem;
          },
        ) => finish(answer.error ? fail(answer.error) : () => resolve(answer)),
      );
      worker.once("error", () => finish(fail("unreadable")));
      worker.once("exit", () => finish(fail("unreadable")));
    },
  );
}

// Text of a few pages that are only an image, when there is a reader for them.
async function recognize(input: Input, missing: number[]) {
  if (
    !process.env.KM_INGEST_OCR_SOCKET ||
    !missing.length ||
    missing.length > 12 ||
    (await sizeOf(input)) > maxRecognized
  )
    return null;
  const bytes = "bytes" in input ? input.bytes : await readFile(input.path);
  const result = JSON.parse(
    (await nativeExtract(bytes, "pdf", missing)).toString("utf8"),
  ) as { pages?: unknown };
  if (
    !Array.isArray(result?.pages) ||
    result.pages.length !== missing.length ||
    !result.pages.every((text) => typeof text === "string")
  )
    throw new Error("Invalid PDF OCR response");
  return result.pages as string[];
}

async function* pdf(input: Input, position: number): AsyncGenerator<Piece> {
  for (let from = position; ; from += pageBlock) {
    const block = await pages(input, from);
    const done = from + block.pages.length;
    const missing = block.pages.flatMap((text, index) =>
      text?.trim() ? [] : [from + index + 1],
    );
    const found = await recognize(input, missing);
    if (found)
      for (const [index, page] of missing.entries())
        block.pages[page - from - 1] = found[index]!;
    yield {
      parts: block.pages.map((text, index) => ({
        label: ["Página " + (from + index + 1)],
        text: text ?? "",
      })),
      done,
      total: block.total,
      unread: block.pages.filter((text) => !text?.trim()).length,
      position: done,
      recognized: !!found,
    };
    if (done >= block.total) return;
  }
}

// Cuts at the end of a paragraph, of a line or, when there is none, anywhere
// that does not separate the two halves of a character.
function cut(text: string, blank: boolean) {
  const paragraph = text.lastIndexOf("\n\n");
  if (blank && paragraph > 0) return paragraph + 2;
  if (blank && text.length < 4 * textStep) return 0;
  const line = text.lastIndexOf("\n");
  if (line >= 0) return line + 1;
  const space = text.lastIndexOf(" ");
  if (space > 0) return space + 1;
  const last = text.charCodeAt(text.length - 1);
  return last >= 0xd800 && last < 0xdc00 ? text.length - 1 : text.length;
}

async function* plain(input: Input, kind: string): AsyncGenerator<Piece> {
  const total = await sizeOf(input);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  const markdown = markdownReader();
  const transcript = kind === "vtt" || kind === "srt";
  const parts = (text: string): Part[] =>
    kind === "md"
      ? markdown(text)
      : transcript
        ? transcriptParts(text)
        : [{ text }];
  const stream: AsyncIterable<Buffer> =
    "bytes" in input
      ? Readable.from([input.bytes])
      : createReadStream(input.path, { highWaterMark: textStep });
  let rest = "";
  let done = 0;
  try {
    for await (const chunk of stream) {
      done += chunk.length;
      rest += decoder.decode(chunk, { stream: true });
      if (rest.includes("\0")) throw new ExtractError("unreadable");
      if (done === total || rest.length < sliceSize) continue;
      // The pair of characters that ends a line may be split between chunks.
      const at = cut(rest, transcript);
      const text = rest.slice(0, at);
      rest = rest.slice(at);
      if (text) yield { parts: parts(text), done, total };
    }
    rest += decoder.decode();
  } catch (error) {
    // Bytes that are not text in UTF-8.
    if (error instanceof TypeError) throw new ExtractError("unreadable");
    throw error;
  }
  if (rest.includes("\0")) throw new ExtractError("unreadable");
  yield { parts: parts(rest), done: total, total };
}

type Zip = { file: yauzl.ZipFile; entries: Map<string, yauzl.Entry> };
const wantedEntry =
  /^(word\/document\.xml|ppt\/slides\/slide\d+\.xml|xl\/(?:sharedStrings\.xml|worksheets\/sheet\d+\.xml))$/;

async function unzip(input: Input): Promise<Zip> {
  const options = { lazyEntries: true, autoClose: false };
  const size = await sizeOf(input);
  return new Promise((resolve, reject) => {
    const opened = (error: Error | null, file?: yauzl.ZipFile) => {
      if (error || !file) return reject(new ExtractError("unreadable"));
      const refuse = () => {
        file.close();
        reject(new ExtractError("unreadable"));
      };
      const entries = new Map<string, yauzl.Entry>();
      let expanded = 0;
      let count = 0;
      file.on("error", refuse);
      file.on("entry", (entry: yauzl.Entry) => {
        if (++count > 200000) return refuse();
        if (wantedEntry.test(entry.fileName)) {
          expanded += entry.uncompressedSize;
          // A small file that grows this much was made to exhaust the server.
          if (
            entry.isEncrypted() ||
            entries.has(entry.fileName) ||
            expanded > Math.max(64 * 1024 * 1024, size * 100)
          )
            return refuse();
          entries.set(entry.fileName, entry);
        }
        file.readEntry();
      });
      file.on("end", () => resolve({ file, entries }));
      file.readEntry();
    };
    if ("bytes" in input) yauzl.fromBuffer(input.bytes, options, opened);
    else yauzl.open(input.path, options, opened);
  });
}

// Reads one part of the package. The handler collects what it needs and the
// caller takes it between two stretches of the text.
async function* xml(
  { file, entries }: Zip,
  name: string,
  handle: (parser: SaxesParser<{ xmlns: true }>) => void,
): AsyncGenerator<number> {
  const stream = await new Promise<Readable>((resolve, reject) =>
    file.openReadStream(entries.get(name)!, (error, opened) =>
      error || !opened
        ? reject(new ExtractError("unreadable"))
        : resolve(opened),
    ),
  );
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => {
    throw new Error("Document type unsupported");
  });
  handle(parser);
  const decoder = new TextDecoder("utf-8", { fatal: true });
  try {
    for await (const chunk of stream as AsyncIterable<Buffer>) {
      parser.write(decoder.decode(chunk, { stream: true }));
      yield chunk.length;
    }
    parser.write(decoder.decode()).close();
    yield 0;
  } catch (error) {
    throw error instanceof ExtractError
      ? error
      : new ExtractError("unreadable");
  } finally {
    stream.destroy();
  }
}

// Repeated texts are stored once in a spreadsheet, so a small file may produce
// far more text than its size suggests.
class Lines {
  private list: string[] = [];
  private produced = 0;
  // What the line being read already holds.
  private open = 0;
  waiting = 0;
  constructor(
    private readonly limit: number,
    private readonly atOnce = 64 * 1024 * 1024,
  ) {}
  // Counted before the text of a row is joined, which is what takes memory.
  count(length: number) {
    this.produced += length;
    this.waiting += length;
    this.open += length;
    if (this.produced > this.limit || this.waiting > this.atOnce)
      throw new ExtractError("too_large");
  }
  push(line: string) {
    this.list.push(line);
    this.open = 0;
  }
  take() {
    this.waiting = this.open;
    return this.list.splice(0).join("\n");
  }
}

const textLines =
  (
    rows: { push(line: string): void; count?(length: number): void },
    boundary: string,
    valueTag: string,
  ) =>
  (parser: SaxesParser<{ xmlns: true }>) => {
    let line = "";
    let inside = false;
    parser.on("opentag", (tag) => {
      if (tag.local === valueTag) inside = true;
    });
    parser.on("text", (text) => {
      if (!inside) return;
      rows.count?.(text.length);
      line += text;
    });
    parser.on("closetag", (tag) => {
      if (tag.local === valueTag) inside = false;
      if (tag.local === boundary) {
        rows.count?.(1);
        rows.push(line);
        line = "";
      }
    });
  };

const cells =
  (rows: Lines, dictionary: string[]) =>
  (parser: SaxesParser<{ xmlns: true }>) => {
    let row: string[] = [];
    let within = false;
    let cell = "";
    let kind = "";
    let inside = false;
    parser.on("opentag", (tag) => {
      if (tag.local === "c") {
        kind =
          Object.values(tag.attributes).find((value) => value.local === "t")
            ?.value ?? "";
        cell = "";
      }
      // A valid sheet never opens a row or a cell inside another cell.
      if (within && (tag.local === "c" || tag.local === "row"))
        throw new ExtractError("unreadable");
      if (tag.local === "c") within = true;
      // Text outside a cell belongs to nothing.
      if (within && (tag.local === "v" || tag.local === "t")) inside = true;
    });
    parser.on("text", (text) => {
      if (!inside) return;
      rows.count(text.length);
      cell += text;
    });
    parser.on("closetag", (tag) => {
      if (tag.local === "v" || tag.local === "t") inside = false;
      if (tag.local === "c") {
        const value = kind === "s" ? (dictionary[Number(cell)] ?? "") : cell;
        rows.count(value.length + 3);
        row.push(value);
        cell = "";
        within = false;
      }
      if (tag.local === "row") {
        rows.push(row.join(" | "));
        row = [];
      }
    });
  };

async function* office(input: Input, kind: string): AsyncGenerator<Piece> {
  const zip = await unzip(input);
  try {
    const { entries } = zip;
    const strings = "xl/sharedStrings.xml";
    const names =
      kind === "docx"
        ? ["word/document.xml"]
        : [...entries.keys()]
            .filter((name) =>
              name.startsWith(
                kind === "xlsx" ? "xl/worksheets/" : "ppt/slides/",
              ),
            )
            .sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    if (names.some((name) => !entries.has(name)))
      throw new ExtractError("unreadable");
    const total = [...(kind === "xlsx" ? [strings] : []), ...names].reduce(
      (size, name) => size + (entries.get(name)?.uncompressedSize ?? 0),
      0,
    );
    let done = 0;
    const dictionary: string[] = [];
    if (kind === "xlsx" && entries.has(strings)) {
      // Cells refer to this list, so it stays in memory while they are read.
      if (entries.get(strings)!.uncompressedSize > 256 * 1024 * 1024)
        throw new ExtractError("too_large");
      for await (const size of xml(
        zip,
        strings,
        textLines(dictionary, "si", "t"),
      )) {
        done += size;
        yield { parts: [], done, total };
      }
    }
    const rows = new Lines(Math.max(64 * 1024 * 1024, total * 20));
    for (const name of names) {
      let waiting = 0;
      for await (const size of xml(
        zip,
        name,
        kind === "xlsx" ? cells(rows, dictionary) : textLines(rows, "p", "t"),
      )) {
        done += size;
        waiting += size;
        if (waiting < textStep && rows.waiting < textStep) continue;
        waiting = 0;
        yield {
          parts: [{ text: rows.take() }],
          done,
          total,
        };
      }
      yield { parts: [{ text: rows.take() }], done, total };
    }
  } finally {
    zip.file.close();
  }
}

const kinds = new Map([
  ["mdx", "md"],
  ["markdown", "md"],
]);

export function readPieces(
  extension: string,
  input: Input,
  position = 0,
): AsyncGenerator<Piece> {
  const kind = kinds.get(extension) ?? extension;
  if (kind === "pdf") return pdf(input, position);
  if (["docx", "xlsx", "pptx"].includes(kind)) return office(input, kind);
  return plain(input, kind);
}

export type Slice = {
  content: string;
  marks: NonNullable<Block["marks"]>;
  done: number;
  total: number;
  unread: number;
  position: number | null;
};

// Groups the text in slices of similar size. A page or section larger than a
// slice continues in the next one with the same name.
export async function* readSlices(
  extension: string,
  input: Input,
  position = 0,
  size = sliceSize,
): AsyncGenerator<Slice> {
  let parts: Part[] = [];
  let length = 0;
  let unread = 0;
  let last = { done: 0, total: 0 };
  const slice = (at: number | null): Slice => {
    const { text, marks } = joinParts(parts);
    const result = { content: text, marks, ...last, unread, position: at };
    parts = [];
    length = 0;
    unread = 0;
    return result;
  };
  for await (const piece of readPieces(extension, input, position)) {
    last = { done: piece.done, total: piece.total };
    unread += piece.unread ?? 0;
    for (const part of piece.parts) {
      let { text } = part;
      while (length + text.length > size && (length || text.length > size)) {
        // What is left of this slice is too little for a useful excerpt.
        if (size - length < 2000 || length + text.length <= size * 1.05) {
          if (length + text.length <= size * 1.05) break;
          yield slice(null);
          continue;
        }
        const room = size - length;
        const at = cut(text.slice(0, room), false);
        parts.push({ ...part, text: text.slice(0, at) });
        text = text.slice(at);
        yield slice(null);
      }
      if (text) {
        parts.push({ ...part, text });
        length += text.length;
      }
    }
    if (piece.position !== undefined) yield slice(piece.position);
    // Tells the progress even when there is nothing to keep yet.
    else if (!piece.parts.length)
      yield { content: "", marks: [], ...last, unread: 0, position: null };
  }
  if (length || unread) yield slice(null);
}

export const characters = (text: string) => {
  const pairs = text.match(/[\ud800-\udbff][\udc00-\udfff]/g)?.length ?? 0;
  // The database and the citations count a pair of halves as one character.
  return text.length - pairs;
};
