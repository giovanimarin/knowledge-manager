import { createHash } from "node:crypto";

// The content of a backup before the encryption: one line about the backup,
// then each file as a line with its name and size, its bytes and a line with
// their digest, and a last line with how many files there are. No file needs to
// fit in memory, and a copy that ends early is noticed.
export type ArchiveHead = {
  format: 3;
  id: string;
  takenAt: string;
  migration: number;
};
export type ArchiveEntry = {
  name: string;
  size: number;
  content: AsyncIterable<Buffer>;
};
export class ArchiveProblem extends Error {}

const names =
  /^(database\.dump|identity\.age|objects\/[0-9a-f-]{36}(\/[0-9a-f-]{36})?)$/i;

export async function* writeArchive(
  head: ArchiveHead,
  entries: AsyncIterable<ArchiveEntry & { sha256?: string | null }>,
): AsyncGenerator<Buffer> {
  yield Buffer.from(JSON.stringify(head) + "\n");
  let count = 0;
  for await (const { name, size, content, sha256 } of entries) {
    if (!names.test(name)) throw new ArchiveProblem("Invalid name");
    yield Buffer.from(JSON.stringify({ name, size }) + "\n");
    const hash = createHash("sha256");
    let sent = 0;
    for await (const part of content) {
      hash.update(part);
      sent += part.length;
      yield part;
    }
    const digest = hash.digest("hex");
    if (sent !== size || (sha256 && sha256 !== digest))
      throw new ArchiveProblem("corrupted");
    yield Buffer.from(digest + "\n");
    count++;
  }
  yield Buffer.from(JSON.stringify({ end: count }) + "\n");
}

// Gives each file to "receive", which must read its content to the end.
export async function readArchive(
  source: AsyncIterable<Buffer>,
  receive: (entry: ArchiveEntry, head: ArchiveHead) => Promise<void>,
) {
  const parts = source[Symbol.asyncIterator]();
  let rest: Buffer = Buffer.alloc(0);
  const more = async () => {
    const { done, value } = await parts.next();
    if (done) return false;
    rest = rest.length ? Buffer.concat([rest, value]) : value;
    return true;
  };
  const line = async () => {
    let end;
    while ((end = rest.indexOf(10)) < 0)
      if (rest.length > 4096 || !(await more()))
        throw new ArchiveProblem("corrupted");
    const text = rest.subarray(0, end).toString();
    rest = rest.subarray(end + 1);
    return text;
  };
  const parsed = async () => {
    try {
      return JSON.parse(await line()) as Record<string, unknown>;
    } catch (error) {
      if (error instanceof SyntaxError) throw new ArchiveProblem("corrupted");
      throw error;
    }
  };
  const head = (await parsed()) as unknown as ArchiveHead;
  if (head.format !== 3) throw new ArchiveProblem("corrupted");
  const seen = new Set<string>();
  for (;;) {
    const { name, size, end } = await parsed();
    if (end !== undefined) {
      if (end !== seen.size || rest.length || (await more()))
        throw new ArchiveProblem("corrupted");
      return { head, count: seen.size };
    }
    if (
      typeof name !== "string" ||
      !names.test(name) ||
      seen.has(name) ||
      !Number.isSafeInteger(size) ||
      Number(size) < 0
    )
      throw new ArchiveProblem("corrupted");
    seen.add(name);
    const hash = createHash("sha256");
    let left = Number(size);
    const content = async function* () {
      while (left) {
        if (!rest.length && !(await more()))
          throw new ArchiveProblem("corrupted");
        const part = rest.subarray(0, left);
        rest = rest.subarray(part.length);
        left -= part.length;
        hash.update(part);
        yield part;
      }
    };
    await receive({ name, size: Number(size), content: content() }, head);
    if (left || (await line()) !== hash.digest("hex"))
      throw new ArchiveProblem("corrupted");
  }
}
