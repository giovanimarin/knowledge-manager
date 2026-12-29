import { sql } from "kysely";
import type { TenantTransaction } from "./index.js";
import { diskFits } from "./objects.js";

export type Stage = {
  name: "receive" | "check" | "read" | "split" | "meaning";
  done: number;
  total: number | null;
  unit: "bytes" | "pages" | "excerpts";
  finished?: boolean;
};

// Records how far the preparation of a file is. Nothing happens when the file
// was erased meanwhile.
export async function recordStage(
  tx: TenantTransaction,
  tenant: string,
  file: { source: string; key: string; attachment: string },
  { name, done, total, unit, finished = false }: Stage,
) {
  await sql`insert into km.ingest_progress(tenant_id,source_id,remote_key,attachment_id,stage,done,total,unit,finished_at)
    select o.tenant_id,o.source_id,o.remote_key,${file.attachment}::uuid,${name},${done}::bigint,${total}::bigint,${unit},
      case when ${finished} then clock_timestamp() end
    from km.ingest_objects o where o.tenant_id=${tenant} and o.source_id=${file.source} and o.remote_key=${file.key}
      -- A version replaced while it was being prepared has nothing to show.
      and not exists(select from km.wiki_attachments a where a.tenant_id=o.tenant_id
        and a.id=${file.attachment}::uuid and a.superseded_at is not null)
    on conflict(tenant_id,attachment_id,stage) do update
      set done=excluded.done,total=excluded.total,unit=excluded.unit,finished_at=excluded.finished_at`.execute(
    tx,
  );
}

// An organization with a contracted limit follows it. The others share the
// disk, which always keeps room for the database.
export async function storageFull(
  tx: TenantTransaction,
  tenant: string,
  bytes: number,
  // What is already on the disk no longer needs room.
  stored = false,
) {
  const { used, awaited, storage_bytes, expired } = (
    await sql<{
      used: string;
      awaited: string;
      storage_bytes: string | null;
      expired: boolean;
    }>`select
      (select coalesce(sum(coalesce(object_size,octet_length(bytes))),0) from km.wiki_attachments where tenant_id=${tenant})
        +(select coalesce(sum(size),0) from km.knowledge_uploads where tenant_id=${tenant}) used,
      (select coalesce(sum(size-received),0) from km.knowledge_uploads where tenant_id=${tenant}) awaited,
      (select storage_bytes from km.tenant_entitlements where tenant_id=${tenant}) storage_bytes,
      coalesce((select expires_at<=clock_timestamp() from km.tenant_entitlements where tenant_id=${tenant}),false) expired`.execute(
      tx,
    )
  ).rows[0]!;
  if (expired) return true;
  if (storage_bytes !== null && Number(used) + bytes > Number(storage_bytes))
    return true;
  return !(await diskFits(Number(awaited) + (stored ? 0 : bytes)));
}
