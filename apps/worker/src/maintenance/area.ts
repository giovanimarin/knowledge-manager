// Opens a backup in a database of its own, which only this service reaches.
// Nothing there is used by the product, and it is discarded afterwards.
import { createHash } from "node:crypto";
import { createWriteStream } from "node:fs";
import { mkdir, rename, rm, stat, statfs, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import {
  ArchiveProblem,
  maintenanceDatabase,
  readArchive,
  required,
  sql,
  type MaintenanceDatabase,
} from "@km/foundation";
import { backupPath, requireSpace, work, type Progress } from "./backup.js";
import { decrypt, Failure, keyFile, load, migrate } from "./tools.js";

const host = process.env.KM_REHEARSAL_HOST ?? "rehearsal";
const owner = "km_bootstrap";
const area = (database: string) =>
  maintenanceDatabase({ host, database, user: owner });
const dumped = join(work, "area.dump");
const objects = join(required("STORAGE_PATH"), "objects");
// In the same volume, until the whole request was read. What a stop leaves here
// goes away when the service starts again.
export const staged = join(required("STORAGE_PATH"), "recovering");
export const clearStaged = () => rm(staged, { recursive: true, force: true });
// The same file of the same request always has the same name, so doing it again
// after a stop leaves nothing behind.
function copyName(request: string, file: string) {
  const hex = createHash("sha256")
    .update(request + file)
    .digest("hex");
  return hex.replace(
    /^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/,
    "$1-$2-4$3-8$4-$5",
  );
}

let open: { backup: string; until: number } | null = null;
const keepFor = 15 * 60000;

async function server<T>(use: (database: MaintenanceDatabase) => Promise<T>) {
  const database = area("postgres");
  try {
    return await use(database);
  } catch (error) {
    const code = String((error as { code?: string }).code ?? "");
    // Not answering, instead of refusing something.
    if (["ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "57P03"].includes(code))
      throw new Failure("area_down");
    throw error;
  } finally {
    await database.destroy();
  }
}

export async function closeArea() {
  open = null;
  await rm(dumped, { force: true });
  await server((database) =>
    sql`drop database if exists area with (force)`.execute(database),
  );
}
export async function closeIdleArea() {
  if (open && open.until < Date.now()) await closeArea();
}

// Goes through every file of a backup, telling how much was read.
export async function through(
  backup: string,
  report: Progress,
  stage: string,
  receive: (name: string, content: AsyncIterable<Buffer>) => Promise<boolean>,
) {
  const path = backupPath(backup);
  const total = await stat(path).then(
    ({ size }) => size,
    () => {
      throw new Failure("backup_gone");
    },
  );
  let done = 0;
  await report(stage, 0, total);
  const told = async function* (content: AsyncIterable<Buffer>) {
    for await (const part of content) {
      done += part.length;
      await report(stage, Math.min(done, total), total);
      yield part;
    }
  };
  try {
    return await decrypt(path, keyFile, (content) =>
      readArchive(content, async (entry) => {
        const source = told(entry.content);
        if (await receive(entry.name, source)) return;
        for await (const part of source) void part;
      }),
    );
  } catch (error) {
    if (error instanceof Failure) throw error;
    if (error instanceof ArchiveProblem) throw new Failure("corrupted");
    throw error;
  }
}

async function prepare(report: Progress) {
  await report("schema");
  await server(async (database) => {
    await sql`drop database if exists area with (force)`.execute(database);
    await sql`do $$ begin
      if not exists(select from pg_roles where rolname='km_maintenance') then
        create role km_maintenance nologin;
      end if; end $$`.execute(database);
    await sql`create database area template template0`.execute(database);
  });
  await load(host, owner, "area", dumped);
  await rm(dumped, { force: true });
  // A backup of an earlier version gets the present structure.
  await migrate(host, owner, "area");
}

async function room(database: MaintenanceDatabase) {
  const { rows } = await sql<{ size: string }>`
    select pg_database_size(current_database()) size`.execute(database);
  await mkdir(work, { recursive: true });
  // The copy of the database and the database made from it.
  await requireSpace(work, 2 * Number(rows[0]!.size));
}
export const store = (path: string, content: AsyncIterable<Buffer>) =>
  pipeline(content, createWriteStream(path, { mode: 0o600 }));

// Opens the whole copy and compares every file with its database.
export async function test(
  database: MaintenanceDatabase,
  backup: string,
  report: Progress,
) {
  await closeArea();
  await room(database);
  const found = new Map<string, string>();
  await through(backup, report, "opening", async (name, content) => {
    if (name === "database.dump") {
      await store(dumped, content);
      return true;
    }
    if (!name.startsWith("objects/")) return false;
    const hash = createHash("sha256");
    for await (const part of content) hash.update(part);
    found.set(name.slice("objects/".length), hash.digest("hex"));
    return true;
  });
  try {
    await prepare(report);
    await report("comparing");
    const opened = area("area");
    try {
      const { rows } = await sql<{ key: string; sha256: string | null }>`
        select tenant_id||'/'||id key,nullif(sha256,repeat('0',64)) sha256
          from km.wiki_attachments where object_size is not null
        union all select id::text,checksum from km.fixture_objects`.execute(
        opened,
      );
      for (const { key, sha256 } of rows) {
        if (!sha256) continue;
        if (!found.has(key)) throw new Failure("missing_file");
        if (found.get(key) !== sha256) throw new Failure("corrupted");
      }
      const { rows: orphans } = await sql<{ lost: string }>`
        select count(*) lost from km.wiki_pages p
        where not exists(select from km.organizations o where o.tenant_id=p.tenant_id)
          or not exists(select from km.wiki_spaces s where (s.tenant_id,s.id)=(p.tenant_id,p.space_id))`.execute(
        opened,
      );
      if (Number(orphans[0]!.lost)) throw new Failure("corrupted");
    } finally {
      await opened.destroy();
    }
  } finally {
    await closeArea();
  }
}

export async function opened(
  database: MaintenanceDatabase,
  backup: string,
  report: Progress,
): Promise<MaintenanceDatabase> {
  if (open?.backup !== backup) {
    await closeArea();
    await room(database);
    let stored = false;
    await through(backup, report, "opening", async (name, content) => {
      if (name !== "database.dump") return false;
      await store(dumped, content);
      stored = true;
      return true;
    });
    if (!stored) throw new Failure("corrupted");
    try {
      await prepare(report);
    } catch (error) {
      await closeArea().catch(() => {});
      throw error;
    }
  }
  open = { backup, until: Date.now() + keepFor };
  return area("area");
}

export type Asked = { backup: string; tenant: string; catalog: string };

// The names of what one organization had in the backup and still has now. What
// was erased for good meanwhile is not even listed.
export async function catalog(
  database: MaintenanceDatabase,
  { backup, tenant, catalog }: Asked,
  report: Progress,
) {
  await sql`delete from km.recovery_catalogs
    where created_at<clock_timestamp()-interval '1 day'`.execute(database);
  const source = await opened(database, backup, report);
  try {
    await report("listing");
    const { rows } = await sql<Record<string, unknown>>`
      select p.id page_id,case when p.source_id is null then 'page' else 'file' end kind,
        p.title,p.space_id,w.title space_title,p.updated_at
      from km.wiki_pages p join km.wiki_spaces w on (w.tenant_id,w.id)=(p.tenant_id,p.space_id)
      left join km.ingest_sources s on (s.tenant_id,s.id)=(p.tenant_id,p.source_id)
      -- What came from a connected origin is read there again.
      where p.tenant_id=${tenant} and (p.source_id is null or s.provider='upload')`.execute(
      source,
    );
    for (let at = 0; at < rows.length; at += 1000)
      await sql`insert into km.recovery_items(tenant_id,catalog_id,page_id,kind,title,space_id,space_title,updated_at)
        select ${tenant},${catalog},i.page_id,i.kind,i.title,i.space_id,i.space_title,i.updated_at
        from jsonb_to_recordset(${JSON.stringify(rows.slice(at, at + 1000))}::jsonb)
          i(page_id uuid,kind text,title text,space_id uuid,space_title text,updated_at timestamptz)
        join km.wiki_pages p on (p.tenant_id,p.id)=(${tenant},i.page_id)
        on conflict do nothing`.execute(database);
    await sql`update km.recovery_catalogs set state='ready'
      where tenant_id=${tenant} and id=${catalog}`.execute(database);
  } finally {
    await source.destroy();
  }
}

type Stored = {
  id: string;
  original: string;
  filename: string;
  content_type: string;
  sha256: string;
  size: number;
};

// Takes what was asked out of the backup. The product itself creates the
// drafts, with the permissions of now.
export async function extract(
  database: MaintenanceDatabase,
  { backup, tenant, catalog }: Asked,
  report: Progress,
) {
  const { rows: asked } = await sql<{
    id: string;
    page: string;
    request: string;
  }>`
    select id,source_page_id page,id||changed_at::text request from km.recovery_copies
    where tenant_id=${tenant} and catalog_id=${catalog} and state='queued'`.execute(
    database,
  );
  if (!asked.length) return;
  const source = await opened(database, backup, report);
  const written: string[] = [];
  try {
    await report("reading");
    await clearStaged();
    await mkdir(staged, { mode: 0o700 });
    const wanted = new Map<string, string>();
    const ready: { id: string; payload: object }[] = [];
    for (const { id, page, request } of asked) {
      const current = await sql`select from km.wiki_pages
        where tenant_id=${tenant} and id=${page}`.execute(database);
      const found = (
        await sql<Record<string, unknown>>`
          select title,content,blocks,tags,category,source_id is not null uploaded
          from km.wiki_pages where tenant_id=${tenant} and id=${page}`.execute(
          source,
        )
      ).rows[0];
      if (!current.rows.length || !found) {
        await sql`update km.recovery_copies set state='failed',problem='erased',changed_at=clock_timestamp()
          where tenant_id=${tenant} and id=${id}`.execute(database);
        continue;
      }
      const { rows: attached } = await sql<
        Omit<Stored, "size" | "original"> & {
          size: number | null;
          bytes: Buffer | null;
        }
      >`select id,filename,content_type,sha256,object_size size,bytes from km.wiki_attachments
        where tenant_id=${tenant} and page_id=${page} and scan_state='clean'
          and superseded_at is null`.execute(source);
      const files: Stored[] = [];
      for (const { bytes, size, ...file } of attached) {
        // A file erased by itself does not return with its page.
        const { rows } = await sql`select from km.wiki_attachments
          where tenant_id=${tenant} and id=${file.id}`.execute(database);
        if (!rows.length) continue;
        const copy = copyName(request, file.id);
        if (bytes) {
          written.push(copy);
          await writeFile(join(staged, copy), bytes, { mode: 0o600 });
        } else wanted.set(`objects/${tenant}/${file.id}`, copy);
        files.push({
          ...file,
          id: copy,
          original: file.id,
          size: size ?? bytes?.length ?? 0,
        });
      }
      ready.push({ id, payload: { ...found, files } });
    }
    const missing = new Set(wanted.keys());
    if (wanted.size) {
      const disk = await statfs(objects);
      const bytes = ready
        .flatMap(({ payload }) => (payload as { files: Stored[] }).files)
        .reduce((sum, { size }) => sum + Number(size), 0);
      if (disk.bavail * disk.bsize < bytes + 512 * 1024 * 1024)
        throw new Failure("disk_full");
      await through(backup, report, "files", async (name, content) => {
        const copy = wanted.get(name);
        if (!copy) return false;
        written.push(copy);
        await store(join(staged, copy), content);
        missing.delete(name);
        return true;
      });
      if (missing.size) throw new Failure("missing_file");
    }
    if (written.length)
      await mkdir(join(objects, tenant), { recursive: true, mode: 0o700 });
    for (const copy of written)
      await rename(join(staged, copy), join(objects, tenant, copy));
    await database.transaction().execute(async (tx) => {
      for (const { id, payload } of ready)
        await sql`update km.recovery_copies set state='extracted',payload=${JSON.stringify(payload)}::jsonb,
          problem=null,changed_at=clock_timestamp()
          where tenant_id=${tenant} and id=${id} and state='queued'`.execute(
          tx,
        );
    });
  } catch (error) {
    for (const copy of written)
      await rm(join(objects, tenant, copy), { force: true });
    throw error;
  } finally {
    await clearStaged();
    await source.destroy();
  }
}

export async function refuse(
  database: MaintenanceDatabase,
  kind: string,
  { tenant, catalog }: Asked,
  problem: string,
) {
  if (kind === "catalog")
    await sql`update km.recovery_catalogs set state='failed',problem=${problem}
      where tenant_id=${tenant} and id=${catalog}`.execute(database);
  else
    await sql`update km.recovery_copies set state='failed',problem=${problem},changed_at=clock_timestamp()
      where tenant_id=${tenant} and catalog_id=${catalog} and state='queued'`.execute(
      database,
    );
}
