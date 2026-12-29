import { once } from "node:events";
import { createReadStream } from "node:fs";
import {
  readFile,
  readdir,
  rename,
  writeFile,
  rm,
  mkdir,
  open,
  stat,
} from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";

const root = process.env.STORAGE_PATH;
const objects = join(root, "objects");
const marker = join(root, ".ready");
const pending = join(root, ".restore-pending");
const objectId =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const objectKey = (key) =>
  typeof key === "string" &&
  key.split("/").length <= 2 &&
  key.split("/").every((part) => objectId.test(part));
async function* inventory(dir, prefix = "") {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (!objectId.test(entry.name)) throw new Error("Unexpected storage entry");
    const key = prefix + entry.name;
    if (entry.isDirectory() && !prefix)
      yield* inventory(join(dir, entry.name), key + "/");
    else if (entry.isFile()) yield key;
    else throw new Error("Unexpected storage entry");
  }
}
const hash = (bytes) => createHash("sha256").update(bytes).digest("hex");
const stdin = async () => {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks);
};

// A copy is a sequence of objects: a line with the name and the size, the bytes
// and a line with their digest. No object needs to fit in memory.
const format = '{"format":2}\n';
const write = async (bytes) => {
  if (!process.stdout.write(bytes)) await once(process.stdout, "drain");
};
async function digest(path, each = async () => {}) {
  const sum = createHash("sha256");
  for await (const bytes of createReadStream(path)) {
    sum.update(bytes);
    await each(bytes);
  }
  return sum.digest("hex");
}

class Input {
  constructor(source) {
    this.source = source[Symbol.asyncIterator]();
    this.rest = Buffer.alloc(0);
  }
  async more() {
    const { done, value } = await this.source.next();
    if (done) return false;
    this.rest = this.rest.length ? Buffer.concat([this.rest, value]) : value;
    return true;
  }
  async line() {
    let end;
    while ((end = this.rest.indexOf(10)) < 0) {
      if (this.rest.length > 4096 || !(await this.more())) {
        if (!this.rest.length) return null;
        throw new Error("Invalid storage snapshot");
      }
    }
    const line = this.rest.subarray(0, end).toString();
    this.rest = this.rest.subarray(end + 1);
    return line;
  }
  async *bytes(size) {
    while (size) {
      if (!this.rest.length && !(await this.more()))
        throw new Error("Storage snapshot ended early");
      const part = this.rest.subarray(0, size);
      this.rest = this.rest.subarray(part.length);
      size -= part.length;
      yield part;
    }
  }
}

async function restoreObjects(input) {
  const seen = new Set();
  for (let line; (line = await input.line()) !== null;) {
    const { id, size } = JSON.parse(line);
    if (
      !objectKey(id) ||
      seen.has(id) ||
      !Number.isSafeInteger(size) ||
      size < 0
    )
      throw new Error("Invalid object in storage snapshot");
    seen.add(id);
    const parts = id.split("/");
    if (parts.length === 2)
      await mkdir(join(objects, parts[0]), { recursive: true, mode: 0o700 });
    const file = await open(join(objects, id), "wx", 0o600);
    const sum = createHash("sha256");
    try {
      for await (const bytes of input.bytes(size)) {
        sum.update(bytes);
        await file.writeFile(bytes);
      }
    } finally {
      await file.close();
    }
    if ((await input.line()) !== sum.digest("hex"))
      throw new Error("Object checksum mismatch");
  }
}

switch (process.argv[2]) {
  case "verify-start":
    await mkdir(objects, { recursive: true });
    if (
      await readFile(pending).then(
        () => true,
        (error) => {
          if (error.code !== "ENOENT") throw error;
          return false;
        },
      )
    )
      throw new Error("Restore incomplete; use an empty project");
    await writeFile(marker, "");
    break;
  case "complete-restore":
    await rm(pending);
    await writeFile(marker, "");
    break;
  case "maintenance":
    await mkdir(objects, { recursive: true });
    await rm(marker, { force: true });
    await writeFile(pending, "");
    break;
  case "snapshot": {
    const names = [];
    for await (const id of inventory(objects)) names.push(id);
    names.sort((a, b) => a.localeCompare(b));
    await write(format);
    for (const id of names) {
      const path = join(objects, id);
      const { size } = await stat(path);
      await write(JSON.stringify({ id, size }) + "\n");
      await write((await digest(path, write)) + "\n");
    }
    break;
  }
  case "restore": {
    if ((await readdir(objects)).length)
      throw new Error("Restore requires empty storage");
    const input = new Input(process.stdin);
    await input.more();
    if (input.rest[0] !== 91) {
      if ((await input.line()) + "\n" !== format)
        throw new Error("Invalid storage snapshot");
      await restoreObjects(input);
      break;
    }
    // Copies made before the current format are one list.
    while (await input.more());
    const entries = JSON.parse(input.rest.toString());
    if (!Array.isArray(entries)) throw new Error("Invalid storage snapshot");
    const decoded = new Map();
    for (const entry of entries) {
      if (
        !objectKey(entry.id) ||
        decoded.has(entry.id) ||
        typeof entry.data !== "string"
      ) {
        throw new Error("Invalid object in storage snapshot");
      }
      const bytes = Buffer.from(entry.data, "base64");
      if (
        entry.sha256 !== hash(bytes) ||
        bytes.toString("base64") !== entry.data
      ) {
        throw new Error("Object checksum mismatch");
      }
      decoded.set(entry.id, bytes);
    }
    for (const [id, bytes] of decoded) {
      const parts = id.split("/");
      if (parts.length === 2)
        await mkdir(join(objects, parts[0]), { recursive: true, mode: 0o700 });
      await writeFile(join(objects, id), bytes, { flag: "wx", mode: 0o600 });
    }
    break;
  }
  case "prune": {
    for (const key of (await stdin()).toString().split("\n").filter(Boolean)) {
      if (!objectKey(key) || !key.includes("/"))
        throw new Error("Invalid private object key");
      // The maintenance service erases it, after a backup that may need it.
      await mkdir(join(root, "removed"), { recursive: true, mode: 0o700 });
      await rename(
        join(objects, key),
        join(root, "removed", key.replace("/", ".")),
      ).catch((error) => {
        if (error.code !== "ENOENT") throw error;
      });
    }
    break;
  }
  case "reconcile": {
    const referenced = new Set(
      (await stdin()).toString().split("\n").filter(Boolean),
    );
    for (const key of referenced)
      if (!objectKey(key) || !key.includes("/"))
        throw new Error("Invalid private object key");
    for await (const key of inventory(objects))
      if (key.includes("/") && !referenced.has(key))
        await rm(join(objects, key));
    break;
  }
  case "check": {
    const content = await stdin();
    for (const line of content.toString().trim().split("\n").filter(Boolean)) {
      const [id, checksum] = line.split("|");
      if (!objectKey(id) || (await digest(join(objects, id))) !== checksum) {
        throw new Error("Database and storage disagree");
      }
    }
    break;
  }
  default:
    throw new Error("Unknown storage operation");
}
