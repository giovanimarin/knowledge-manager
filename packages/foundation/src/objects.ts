import { mkdir, open, readFile, rm } from "node:fs/promises";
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

export const removeObject = (tenant: string, key: string) =>
  rm(objectPath(tenant, key), { force: true });
