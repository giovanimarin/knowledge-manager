import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import {
  mkdir,
  open,
  readFile,
  readdir,
  rename,
  rm,
  stat,
  statfs,
} from "node:fs/promises";
import { join } from "node:path";
import { required } from "./configuration.js";

const uuid =
  /^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function identifier(value: string) {
  if (!uuid.test(value)) throw new Error("Invalid object ID");
  return value;
}

const namespace = (tenant: string) =>
  join(required("STORAGE_PATH"), "objects", identifier(tenant));

export const objectPath = (tenant: string, key: string) =>
  join(namespace(tenant), identifier(key));

export async function putObject(tenant: string, key: string, bytes: Buffer) {
  await mkdir(namespace(tenant), { recursive: true, mode: 0o700 });
  const path = objectPath(tenant, key);
  const file = await open(path, "wx", 0o600).catch(async (error: unknown) => {
    if (
      !error ||
      typeof error !== "object" ||
      !("code" in error) ||
      error.code !== "EEXIST"
    )
      throw error;
    if (!(await readFile(path)).equals(bytes)) throw error;
    return null;
  });
  if (file) {
    try {
      await file.writeFile(bytes);
      await file.sync();
    } finally {
      await file.close();
    }
  }
}

export const readObject = (tenant: string, key: string) =>
  readFile(objectPath(tenant, key));

const absent = (error: unknown) => {
  if ((error as { code?: string }).code === "ENOENT") return null;
  throw error;
};
const removed = () => join(required("STORAGE_PATH"), "removed");

// Takes the file out of use at once. The maintenance service erases it moments
// later, or at the end of a backup that still needs it.
export async function removeObject(tenant: string, key: string) {
  const path = objectPath(tenant, key);
  await mkdir(removed(), { recursive: true, mode: 0o700 });
  await rename(path, join(removed(), tenant + "." + key)).catch(absent);
}

// Only for who holds the lock of the maintenance service.
export async function eraseRemoved() {
  for (const name of (await readdir(removed()).catch(absent)) ?? [])
    await rm(join(removed(), name), { force: true });
}

// A file by its name in a backup, even when it was removed meanwhile.
export async function storedObject(name: string) {
  const parts = name.split("/").map(identifier);
  for (const path of [
    join(required("STORAGE_PATH"), "objects", ...parts),
    join(removed(), parts.join(".")),
  ]) {
    const found = await stat(path).catch(absent);
    if (!found) continue;
    // Opened now, so a later removal does not take the content away.
    const file = await open(path, "r").catch(absent);
    if (file)
      return {
        size: found.size,
        content: createReadStream(path, { fd: file, autoClose: true }),
      };
  }
  return null;
}

// Space that stays free for the database and the system.
const reserve = 5 * 1024 ** 3;
export const fits = (free: number, whole: number, bytes: number) =>
  free - bytes > Math.min(reserve, whole / 10);

export async function diskFits(bytes: number) {
  const disk = await statfs(required("STORAGE_PATH"));
  return fits(disk.bavail * disk.bsize, disk.blocks * disk.bsize, bytes);
}

// Writes one part of a file being received. Repeating a part is harmless.
// Returns false when the earlier parts are no longer stored.
export async function putPart(
  tenant: string,
  key: string,
  at: number,
  bytes: Buffer,
) {
  await mkdir(namespace(tenant), { recursive: true, mode: 0o700 });
  const file = await open(
    objectPath(tenant, key),
    at ? "r+" : "w",
    0o600,
  ).catch((error: unknown) => {
    if ((error as { code?: string }).code === "ENOENT") return null;
    throw error;
  });
  if (!file) return false;
  try {
    if ((await file.stat()).size < at) return false;
    for (let done = 0; done < bytes.length;)
      done += (await file.write(bytes, done, bytes.length - done, at + done))
        .bytesWritten;
    await file.sync();
    return true;
  } finally {
    await file.close();
  }
}

export async function readPart(
  tenant: string,
  key: string,
  at: number,
  length: number,
) {
  const file = await open(objectPath(tenant, key), "r");
  try {
    const { size } = await file.stat();
    const part = Buffer.alloc(Math.max(0, Math.min(length, size - at)));
    for (let done = 0; done < part.length;) {
      const { bytesRead } = await file.read(
        part,
        done,
        part.length - done,
        at + done,
      );
      if (!bytesRead) throw new Error("Object ended early");
      done += bytesRead;
    }
    return part;
  } finally {
    await file.close();
  }
}

// Stores content as it arrives, without holding it in memory.
export async function putStream(
  tenant: string,
  key: string,
  content: AsyncIterable<Uint8Array> | Iterable<Uint8Array>,
  received: (size: number) => Promise<void>,
) {
  await mkdir(namespace(tenant), { recursive: true, mode: 0o700 });
  const file = await open(objectPath(tenant, key), "wx", 0o600);
  const hash = createHash("sha256");
  let size = 0;
  try {
    for await (const part of content) {
      hash.update(part);
      await file.writeFile(part);
      size += part.length;
      await received(size);
    }
    await file.sync();
  } catch (error) {
    await removeObject(tenant, key);
    throw error;
  } finally {
    await file.close();
  }
  return { size, sha256: hash.digest("hex") };
}
