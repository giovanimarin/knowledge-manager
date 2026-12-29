import { createReadStream } from "node:fs";
import { mkdir, open, rename, rm, stat, statfs } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Readable } from "node:stream";
import {
  ArchiveProblem,
  readArchive,
  required,
  sql,
  storedObject,
  writeArchive,
  type ArchiveEntry,
  type MaintenanceDatabase,
} from "@km/foundation";
import {
  decrypt,
  dump,
  encrypt,
  Failure,
  installationRecipient,
  keyFile,
} from "./tools.js";

export const folder = process.env.KM_BACKUP_PATH ?? "/km-backups";
export const work =
  process.env.KM_MAINTENANCE_PATH ?? "/var/lib/km-maintenance";
export const backupPath = (id: string) => join(folder, id + ".kmbackup");
const partialPath = (id: string) => join(folder, "." + id + ".partial");
const dumpPath = (id: string) => join(work, id + ".dump");

export type Progress = (
  stage: string,
  done?: number,
  total?: number,
) => Promise<void>;
type Stored = { key: string; sha256: string | null; size: string | null };

// Space that stays free after the copy.
const margin = 512 * 1024 * 1024;
export async function requireSpace(path: string, bytes: number) {
  const disk = await statfs(path);
  if (disk.bavail * disk.bsize < bytes + margin) throw new Failure("disk_full");
}

export async function discard(id: string) {
  await rm(partialPath(id), { force: true });
  await rm(partialPath(id) + ".identity", { force: true });
  await rm(dumpPath(id), { force: true });
}

// Copies the database and the files of the same moment, with people working.
// The files of that moment stay stored until the end, because this service is
// the only one that erases them for good, and it does one thing at a time.
export async function backup(
  database: MaintenanceDatabase,
  id: string,
  report: Progress,
) {
  const started = Date.now();
  await report("checking");
  const settings = (
    await sql<{ recovery_recipient: string | null; size: string }>`
      select recovery_recipient,pg_database_size(current_database())+(
        select coalesce(sum(object_size),0) from km.wiki_attachments) size
      from km.maintenance_settings`.execute(database)
  ).rows[0];
  if (!settings?.recovery_recipient) throw new Failure("no_key");
  const recipients = [
    await installationRecipient(),
    settings.recovery_recipient,
  ];
  await mkdir(work, { recursive: true });
  await requireSpace(folder, Number(settings.size));
  await requireSpace(work, Number(settings.size));
  await discard(id);
  // Left by a service that stopped after giving the final name.
  await rm(backupPath(id), { force: true });

  try {
    await report("database");
    const { objects, takenAt, migration } = await database
      .transaction()
      .setIsolationLevel("repeatable read")
      .execute(async (tx) => {
        const now = (
          await sql<{ snapshot: string; taken: Date; migration: number }>`
            select pg_export_snapshot() snapshot,now() taken,
              (select max(version) from km.migrations) migration`.execute(tx)
        ).rows[0]!;
        // A file whose reading has not finished has no digest yet.
        const { rows } = await sql<Stored>`
          select tenant_id||'/'||id key,nullif(sha256,repeat('0',64)) sha256,object_size size
            from km.wiki_attachments where object_size is not null
          union all select id::text,checksum,null from km.fixture_objects`.execute(
          tx,
        );
        await dump(dumpPath(id), now.snapshot, [
          // A sending under way continues only in this installation.
          "km.knowledge_uploads",
          "km.maintenance_jobs",
          "km.company_restores",
          "km.backups",
          "km.backup_downloads",
          "km.recovery_catalogs",
          "km.recovery_items",
          "km.recovery_copies",
        ]);
        return {
          objects: rows,
          takenAt: now.taken.toISOString(),
          migration: now.migration,
        };
      });

    const total =
      (await stat(dumpPath(id))).size +
      objects.reduce((sum, { size }) => sum + Number(size ?? 0), 0);
    let done = 0;
    const counted = async function* (content: AsyncIterable<Buffer>) {
      for await (const part of content) {
        done += part.length;
        await report("files", Math.min(done, total), total);
        yield part;
      }
    };
    const entries = async function* (): AsyncGenerator<
      ArchiveEntry & { sha256?: string | null }
    > {
      yield {
        name: "database.dump",
        size: (await stat(dumpPath(id))).size,
        content: counted(createReadStream(dumpPath(id))),
      };
      // The key that opens the stored credentials has its own encryption, so it
      // is never open, not even while the backup is being read.
      const secret = partialPath(id) + ".identity";
      await rm(secret, { force: true });
      try {
        await encrypt(
          Readable.from([Buffer.from(required("KM_IDENTITY_KEY"))]),
          recipients,
          secret,
        );
        yield {
          name: "identity.age",
          size: (await stat(secret)).size,
          content: createReadStream(secret),
        };
      } finally {
        await rm(secret, { force: true });
      }
      for (const { key, sha256 } of objects) {
        const stored = await storedObject(key);
        if (!stored) {
          if (sha256) throw new Failure("missing_file");
          continue;
        }
        yield {
          name: "objects/" + key,
          size: stored.size,
          sha256,
          content: counted(stored.content),
        };
      }
    };
    await report("files", 0, total);
    await encrypt(
      writeArchive({ format: 3, id, takenAt, migration }, entries()),
      recipients,
      partialPath(id),
    );
    await rm(dumpPath(id), { force: true });

    const { count } = await verify(partialPath(id), report);
    await rename(partialPath(id), backupPath(id));
    const parent = await open(dirname(backupPath(id)), "r");
    await parent.sync().finally(() => parent.close());
    return {
      takenAt,
      migration,
      objects: count - 2,
      size: (await stat(backupPath(id))).size,
      duration: Date.now() - started,
    };
  } catch (error) {
    await discard(id).catch(() => {});
    throw error instanceof ArchiveProblem ? new Failure("corrupted") : error;
  }
}

// Opens the copy as a restoration would and compares every digest.
export async function verify(path: string, report: Progress) {
  const total = (await stat(path)).size;
  let done = 0;
  await report("verifying", 0, total);
  try {
    return await decrypt(path, keyFile, (content) =>
      readArchive(content, async (entry) => {
        for await (const part of entry.content) {
          done += part.length;
          await report("verifying", Math.min(done, total), total);
        }
      }),
    );
  } catch (error) {
    if (error instanceof Failure) throw error;
    // The tool refuses content changed or cut after the encryption.
    throw new Failure("corrupted");
  }
}
