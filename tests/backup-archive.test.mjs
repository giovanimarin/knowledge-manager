import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtemp, readdir, writeFile, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  eraseRemoved,
  readArchive,
  removeObject,
  storedObject,
  writeArchive,
} from "../packages/foundation/dist/index.js";

const tenant = "11111111-1111-4111-8111-111111111111";
const file = (n) => `22222222-2222-4222-8222-${String(n).padStart(12, "0")}`;
const head = { format: 3, id: file(0), takenAt: "2026-12-29", migration: 54 };
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
async function* parts(bytes, size = 700) {
  for (let at = 0; at < bytes.length; at += size)
    yield bytes.subarray(at, at + size);
}
const contents = [randomBytes(5000), Buffer.alloc(0), Buffer.from("a\nb\n")];
async function* entries(change = {}) {
  for (const [n, bytes] of contents.entries())
    yield {
      name: `objects/${tenant}/${file(n)}`,
      size: bytes.length,
      sha256: digest(bytes),
      content: parts(bytes),
      ...change,
    };
}
const collect = async (source) => {
  const list = [];
  for await (const part of source) list.push(part);
  return Buffer.concat(list);
};
async function read(bytes) {
  const found = [];
  const result = await readArchive(parts(bytes, 97), async (entry) => {
    found.push([entry.name, await collect(entry.content)]);
  });
  return { ...result, found };
}

test("a backup gives back every file, whatever its bytes", async () => {
  const bytes = await collect(writeArchive(head, entries()));
  const { found, count, head: seen } = await read(bytes);
  assert.equal(count, 3);
  assert.deepEqual(seen, head);
  assert.deepEqual(
    found.map(([, content]) => content),
    contents,
  );
});

test("a backup cut, changed or extended is refused", async () => {
  const bytes = await collect(writeArchive(head, entries()));
  for (const size of [0, 50, 3000, bytes.length - 12, bytes.length - 1])
    await assert.rejects(read(bytes.subarray(0, size)), {
      message: "corrupted",
    });
  const changed = Buffer.from(bytes);
  changed[2000] ^= 1;
  await assert.rejects(read(changed), { message: "corrupted" });
  await assert.rejects(read(Buffer.concat([bytes, Buffer.from("x")])), {
    message: "corrupted",
  });
});

test("a file different from what the database says stops the backup", async () => {
  for (const change of [{ sha256: digest(Buffer.from("x")) }, { size: 1 }])
    await assert.rejects(collect(writeArchive(head, entries(change))), {
      message: "corrupted",
    });
});

test("a backup never writes outside its folder", async () => {
  for (const name of ["../x", "objects/../x", "/etc/x", "objects/a/b/c"])
    await assert.rejects(collect(writeArchive(head, entries({ name }))));
  const forged = Buffer.from(
    JSON.stringify(head) + '\n{"name":"objects/../../x","size":0}\n',
  );
  await assert.rejects(read(forged), { message: "corrupted" });
});

test("a removed file leaves at once and is still there for the backup", async () => {
  const root = await mkdtemp(join(tmpdir(), "km-objects-"));
  const before = process.env.STORAGE_PATH;
  process.env.STORAGE_PATH = root;
  try {
    await mkdir(join(root, "objects", tenant), { recursive: true });
    await writeFile(join(root, "objects", tenant, file(1)), "texto");
    const name = tenant + "/" + file(1);
    const open = await storedObject(name);
    await removeObject(tenant, file(1));
    await removeObject(tenant, file(1));
    assert.deepEqual(await readdir(join(root, "objects", tenant)), []);
    const kept = await storedObject(name);
    assert.equal(kept.size, 5);
    await eraseRemoved();
    assert.equal(await storedObject(name), null);
    // What was already open is read to the end.
    assert.equal(String(await collect(open.content)), "texto");
    assert.equal(String(await collect(kept.content)), "texto");
  } finally {
    if (before === undefined) delete process.env.STORAGE_PATH;
    else process.env.STORAGE_PATH = before;
  }
});
