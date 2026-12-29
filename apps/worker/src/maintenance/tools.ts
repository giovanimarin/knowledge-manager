import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { createReadStream, createWriteStream } from "node:fs";
import { readFile } from "node:fs/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

// Codes the screen explains. Nothing else about the failure leaves the service.
export type Problem =
  | "no_key"
  | "disk_full"
  | "corrupted"
  | "missing_file"
  | "interrupted"
  | "area_down"
  | "unknown_table"
  | "no_company"
  | "backup_gone"
  | "unexpected";
export class Failure extends Error {
  constructor(readonly problem: Problem) {
    super(problem);
  }
}

export const keyFile = process.env.KM_MAINTENANCE_KEY ?? "/km-keys/backup.key";

// The age tool writes the public half as a comment of the private file.
export async function installationRecipient() {
  const text = await readFile(keyFile, "utf8");
  const recipient = /^# public key: (age1[a-z0-9]+)$/m.exec(text)?.[1];
  if (!recipient) throw new Error("Invalid installation key");
  return recipient;
}

const full = /No space left on device|ENOSPC|Disk quota exceeded/i;
const outOfSpace = (error: unknown) =>
  ["ENOSPC", "EDQUOT"].includes((error as { code?: string }).code ?? "") ||
  full.test(String((error as Error)?.message ?? ""));

// Runs a program and tells apart a full disk from the other failures. What the
// program says may contain names, so it is never recorded.
function run(command: string, parameters: string[], stdin: boolean) {
  const child = spawn(command, parameters, {
    stdio: [stdin ? "pipe" : "ignore", "pipe", "pipe"],
  });
  let said = "";
  child.stderr!.on("data", (part: Buffer) => {
    if (said.length < 4000) said += part.toString("utf8");
  });
  const ended = new Promise<void>((resolve, reject) => {
    child.on("error", reject);
    child.on("close", (code) =>
      code === 0
        ? resolve()
        : reject(
            full.test(said) ? new Failure("disk_full") : new Error(command),
          ),
    );
  });
  ended.catch(() => {});
  return { child, ended };
}

async function settle(work: Promise<unknown>[]) {
  const results = await Promise.allSettled(work);
  const errors = results.flatMap((result) =>
    result.status === "rejected" ? [result.reason as unknown] : [],
  );
  // The cause may come from any side of the pipe. A closed pipe is only an effect.
  const cause =
    errors.find((error) => error instanceof Failure) ??
    errors.find(outOfSpace) ??
    errors.find((error) => (error as { code?: string }).code !== "EPIPE") ??
    errors[0];
  if (!cause) return;
  if (!(cause instanceof Failure) && outOfSpace(cause))
    throw new Failure("disk_full");
  throw cause;
}

export async function dump(path: string, snapshot: string, skipped: string[]) {
  const { child, ended } = run(
    "pg_dump",
    [
      "--format=custom",
      // The whole file is encrypted later. A light compression keeps it quick.
      "--compress=1",
      "--snapshot=" + snapshot,
      ...skipped.map((table) => "--exclude-table-data=" + table),
      "--exclude-table=km_restore.*",
    ],
    false,
  );
  await settle([
    pipeline(child.stdout!, createWriteStream(path, { mode: 0o600 })),
    ended,
  ]);
}

export async function encrypt(
  content: AsyncIterable<Buffer>,
  recipients: string[],
  path: string,
) {
  const { child, ended } = run(
    "age",
    recipients.flatMap((recipient) => ["-r", recipient]),
    true,
  );
  await settle([
    pipeline(Readable.from(content, { objectMode: false }), child.stdin!),
    pipeline(
      child.stdout!,
      createWriteStream(path, { flags: "wx", mode: 0o644, flush: true }),
    ),
    ended,
  ]);
}

export async function decrypt<T>(
  path: string,
  key: string,
  read: (content: AsyncIterable<Buffer>) => Promise<T>,
) {
  const { child, ended } = run("age", ["-d", "-i", key], true);
  let result: T | undefined;
  await settle([
    pipeline(createReadStream(path), child.stdin!),
    read(child.stdout!).then(
      (value) => {
        result = value;
      },
      (error: unknown) => {
        child.kill();
        throw error;
      },
    ),
    ended,
  ]);
  return result as T;
}

// Fills an empty database with the copy of another.
export async function load(
  host: string,
  user: string,
  database: string,
  path: string,
) {
  const { child, ended } = run(
    "pg_restore",
    [
      ...["-h", host, "-U", user, "-d", database],
      ...["--exit-on-error", "--single-transaction", path],
    ],
    false,
  );
  child.stdout!.resume();
  await settle([ended]);
}

const schema = process.env.KM_SCHEMA_PATH ?? "/app/infra";
// The names the migrations expect, read from the script that uses them.
async function migrationValues(folder: string) {
  const script = await readFile(join(folder, "migrate.sql"), "utf8");
  const values: [string, string][] = [];
  for (const [, version, name] of script.matchAll(
    /INSERT INTO km\.migrations VALUES \((\d+), :'([a-z_]+)'\)/g,
  )) {
    const text = await readFile(join(folder, `v${version}-up.sql`));
    values.push([name!, createHash("sha256").update(text).digest("hex")]);
  }
  return values;
}

export async function migrate(host: string, user: string, database: string) {
  const values = await migrationValues(schema);
  const { child, ended } = run(
    "psql",
    [
      ...["-X", "-q", "-v", "ON_ERROR_STOP=1"],
      ...values.flatMap(([name, value]) => ["-v", `${name}=${value}`]),
      ...["-h", host, "-U", user, "-d", database],
      ...["-f", join(schema, "migrate.sql")],
    ],
    false,
  );
  child.stdout!.resume();
  await settle([ended]);
}

// Takes the rows of one organization from the opened backup to the place where
// they are prepared. The parameters are names of the schema and an identifier.
export async function copyRows(
  table: string,
  columns: string[],
  tenant: string,
) {
  if (![table, ...columns].every((name) => /^[a-z0-9_]+$/.test(name)))
    throw new Error("Invalid name");
  if (!/^[0-9a-f-]{36}$/.test(tenant)) throw new Error("Invalid organization");
  const list = columns.join(",");
  const options = ["-X", "-q", "-v", "ON_ERROR_STOP=1"];
  const from = run(
    "psql",
    [
      ...options,
      ...["-h", process.env.KM_REHEARSAL_HOST ?? "rehearsal"],
      ...["-U", "km_bootstrap", "-d", "area", "-c"],
      `copy (select ${list} from km.${table} where tenant_id='${tenant}') to stdout`,
    ],
    false,
  );
  const to = run(
    "psql",
    [...options, "-c", `copy km_restore.${table}(${list}) from stdin`],
    true,
  );
  to.child.stdout!.resume();
  await settle([
    pipeline(from.child.stdout!, to.child.stdin!),
    from.ended,
    to.ended,
  ]);
}
