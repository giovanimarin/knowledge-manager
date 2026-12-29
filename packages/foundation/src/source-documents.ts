import { createHash, randomUUID } from "node:crypto";
import { sql, type RawBuilder } from "kysely";
import type { TenantTransaction } from "./index.js";

export type SourceOwner = {
  id: string;
  space_id: string;
  created_by: string;
};

const lock = (tx: TenantTransaction, tenant: string) =>
  sql`select pg_advisory_xact_lock(71189004,hashtext(${tenant}))`.execute(tx);

const event = (
  tx: TenantTransaction,
  tenant: string,
  page: string,
  publication: string,
  revision: number,
  kind: "published" | "withdrawn",
) =>
  sql`insert into km.editor_outbox(tenant_id,page_id,publication_id,revision,kind)
    values(${tenant},${page},${publication},${revision},${kind})`.execute(tx);

const saveVersion = (tx: TenantTransaction, tenant: string, page: string) =>
  sql`insert into km.editor_versions(tenant_id,page_id,revision,actor_id,title,content,blocks)
    select tenant_id,id,revision,null,title,content,blocks from km.wiki_pages
    where tenant_id=${tenant} and id=${page} on conflict do nothing`.execute(
    tx,
  );

async function discard(
  tx: TenantTransaction,
  tenant: string,
  attachment: string,
) {
  await sql`delete from km.wiki_attachments
    where tenant_id=${tenant} and id=${attachment} and scan_state<>'clean'`.execute(
    tx,
  );
}

// Where a file name is unique. A Drive file keeps its identifier in any folder,
// so its restriction also holds when another folder brings the file back.
const originScope = sql`case when s.provider='drive' then '' else lower(coalesce(s.target,'')) end`;

// A restriction belongs to the file. It follows the same name or, when the
// origin identifies content, the same content under another name.
async function restoreRestrictions(
  tx: TenantTransaction,
  tenant: string,
  source: string,
  page: string,
  file: { key: string; version: string },
  existing: boolean,
) {
  const earlier = (
    await sql<{ page_id: string }>`select r.page_id
      from km.ingest_restricted_files r join km.ingest_sources s on (s.tenant_id,s.space_id,s.provider)
        =(r.tenant_id,r.space_id,r.provider) and ${originScope}=r.target
      where r.tenant_id=${tenant} and s.id=${source}
        and r.page_id<>${page}
        and (${file.version}=any(r.versions) or (r.remote_key=${file.key} and not ${existing}))`.execute(
      tx,
    )
  ).rows.map(({ page_id }) => page_id);
  if (!earlier.length) return;
  await sql`update km.ingest_restricted_files set inherited_by=${page}
    where tenant_id=${tenant} and page_id=any(${earlier}::uuid[])`.execute(tx);
  await sql`insert into km.identity_grants(tenant_id,id,role_id,member_id,group_id,client_id,resource_id,effect,
      valid_from,valid_until,purpose,channel,require_step_up)
    select tenant_id,gen_random_uuid(),role_id,member_id,group_id,client_id,${page},effect,
      valid_from,valid_until,purpose,channel,require_step_up from km.identity_grants g
    where tenant_id=${tenant} and resource_id=any(${earlier}::uuid[]) and effect='deny'
      and (valid_until is null or valid_until>now())
      and not exists(select from km.identity_grants own where own.tenant_id=g.tenant_id and own.resource_id=${page}
        and (own.role_id,own.effect)=(g.role_id,g.effect)
        and (own.member_id,own.group_id,own.client_id,own.valid_from,own.valid_until,own.purpose,own.channel)
          is not distinct from (g.member_id,g.group_id,g.client_id,g.valid_from,g.valid_until,g.purpose,g.channel))`.execute(
    tx,
  );
  await sql`update km.identity_resources r set classification=strictest.classification
    from (select classification from km.identity_resources
      where tenant_id=${tenant} and (id=any(${earlier}::uuid[]) or id=${page})
      order by array_position(${classifications}::text[],classification) desc limit 1) strictest
    where r.tenant_id=${tenant} and r.id=${page}`.execute(tx);
  await sql`update km.organizations set policy_epoch=policy_epoch+1 where tenant_id=${tenant}`.execute(
    tx,
  );
}

const classifications = ["public", "internal", "confidential", "restricted"];

// Registers bytes that are already stored. Nothing can read the document until
// the worker checks the file and publishes it. Returns the objects to erase.
export async function stageDocument(
  tx: TenantTransaction,
  tenant: string,
  source: SourceOwner,
  file: {
    key: string;
    title: string;
    filename: string;
    contentType: string;
    version: string;
    url: string | null;
    attachment: string;
    size: number;
    sha256: string;
    sentBy?: string;
  },
) {
  await lock(tx, tenant);
  const prior = (
    await sql<{
      page_id: string | null;
      pending_attachment: string | null;
    }>`select page_id,pending_attachment from km.ingest_objects
      where tenant_id=${tenant} and source_id=${source.id} and remote_key=${file.key}`.execute(
      tx,
    )
  ).rows[0];
  let page = prior?.page_id ?? null;
  if (!page) {
    page = randomUUID();
    await sql`insert into km.identity_resources(tenant_id,id,parent_id,classification)
      select tenant_id,${page},id,classification from km.identity_resources
      where tenant_id=${tenant} and id=${source.space_id}`.execute(tx);
    await sql`insert into km.wiki_pages(tenant_id,id,space_id,title,source_id)
      values(${tenant},${page},${source.space_id},${file.title},${source.id})`.execute(
      tx,
    );
  }
  await restoreRestrictions(
    tx,
    tenant,
    source.id,
    page,
    file,
    !!prior?.page_id,
  );
  if (prior?.pending_attachment)
    await discard(tx, tenant, prior.pending_attachment);
  await sql`insert into km.wiki_attachments(tenant_id,page_id,id,filename,content_type,object_size,sha256,scan_state,origin_url)
    values(${tenant},${page},${file.attachment},${file.filename},${file.contentType},${file.size},${file.sha256},'pending',${file.url})`.execute(
    tx,
  );
  await sql`insert into km.ingest_objects(tenant_id,source_id,remote_key,version,page_id,state,status,title,url,pending_version,pending_attachment,sent_by)
    values(${tenant},${source.id},${file.key},'',${page},'direct','processing',${file.title},${file.url},${file.version},${file.attachment},${file.sentBy ?? null})
    on conflict(tenant_id,source_id,remote_key) do update set page_id=excluded.page_id,status='processing',error=null,
      title=excluded.title,url=excluded.url,pending_version=excluded.pending_version,
      pending_attachment=excluded.pending_attachment,sent_by=excluded.sent_by,attempts=0,next_at=now(),changed_at=now()`.execute(
    tx,
  );
  // The record of the published version stays until another takes its place.
  await sql`delete from km.ingest_progress p where p.tenant_id=${tenant} and p.source_id=${source.id}
    and p.remote_key=${file.key} and p.attachment_id<>${file.attachment}
    and not exists(select from km.wiki_attachments a where (a.tenant_id,a.id)=(p.tenant_id,p.attachment_id)
      and a.scan_state='clean')`.execute(tx);
  return {
    page,
    stale: prior?.pending_attachment ? [prior.pending_attachment] : [],
  };
}

// Digest of a file that arrived in parts and was not read whole yet.
export const unidentified = "0".repeat(64);

// A file that arrived in parts is only identified after it is read whole. The
// rules that belong to its content are applied then, before it is published.
// Returns "unchanged" when the published version has the same content.
export async function identifyDocument(
  tx: TenantTransaction,
  tenant: string,
  source: SourceOwner,
  key: string,
  attachment: string,
  sha256: string,
) {
  await lock(tx, tenant);
  const current = (
    await sql<{ page_id: string; version: string }>`select o.page_id,o.version
      from km.ingest_objects o where o.tenant_id=${tenant} and o.source_id=${source.id}
        and o.remote_key=${key} and o.pending_attachment=${attachment} for update`.execute(
      tx,
    )
  ).rows[0];
  if (!current) return "gone";
  if (current.version === sha256) {
    await discard(tx, tenant, attachment);
    await sql`update km.ingest_objects set status='ready',error=null,pending_version=null,
        pending_attachment=null,attempts=0,changed_at=now()
      where tenant_id=${tenant} and source_id=${source.id} and remote_key=${key}`.execute(
      tx,
    );
    await sql`delete from km.ingest_progress where tenant_id=${tenant} and attachment_id=${attachment}`.execute(
      tx,
    );
    return "unchanged";
  }
  await sql`update km.wiki_attachments set sha256=${sha256}
    where tenant_id=${tenant} and id=${attachment}`.execute(tx);
  await sql`update km.ingest_objects set pending_version=${sha256}
    where tenant_id=${tenant} and source_id=${source.id} and remote_key=${key}`.execute(
    tx,
  );
  await restoreRestrictions(
    tx,
    tenant,
    source.id,
    current.page_id,
    { key, version: sha256 },
    true,
  );
  return "identified";
}

type Staged = {
  page_id: string;
  title: string;
  pending_version: string;
  revision: number;
  published: number | null;
  sent_by: string | null;
};

const staged = async (
  tx: TenantTransaction,
  tenant: string,
  source: string,
  key: string,
  attachment: string,
  condition: RawBuilder<unknown> = sql`true`,
) =>
  (
    await sql<Staged>`select o.page_id,o.title,o.pending_version,o.sent_by,w.revision,
      (select max(p.revision) from km.editor_publications p
        where (p.tenant_id,p.page_id)=(o.tenant_id,o.page_id)) published
    from km.ingest_objects o join km.wiki_pages w on (w.tenant_id,w.id)=(o.tenant_id,o.page_id)
    join km.ingest_sources s on (s.tenant_id,s.id)=(o.tenant_id,o.source_id)
    where o.tenant_id=${tenant} and o.source_id=${source} and o.remote_key=${key}
      and o.pending_attachment=${attachment} and s.revoked_at is null and w.deleted_batch is null and ${condition}`.execute(
      tx,
    )
  ).rows[0];

// Publishes a checked file. Replacing a version uses one timestamp for the
// withdrawal and the publication, which is how stored answers recognize it.
export async function finalizeDocument(
  tx: TenantTransaction,
  tenant: string,
  source: SourceOwner,
  key: string,
  attachment: string,
  unreadPages: number,
  // Whether the source may still publish. Reading a file can take minutes.
  running: RawBuilder<unknown>,
) {
  // The publication refers to whoever sent the file. A request of that person
  // locks the person first and the wiki later, so the same order is kept here.
  await sql`select from km.memberships where tenant_id=${tenant} and id in (${source.created_by},
    (select sent_by from km.ingest_objects where tenant_id=${tenant} and source_id=${source.id} and remote_key=${key}))
    order by id for key share`.execute(tx);
  await lock(tx, tenant);
  const current = await staged(tx, tenant, source.id, key, attachment, running);
  if (!current) return false;
  const page = current.page_id;
  await sql`update km.wiki_attachments set superseded_at=now()
    where tenant_id=${tenant} and page_id=${page} and id<>${attachment} and superseded_at is null`.execute(
    tx,
  );
  await sql`update km.wiki_attachments set scan_state='clean'
    where tenant_id=${tenant} and page_id=${page} and id=${attachment}`.execute(
    tx,
  );
  const revision =
    current.published === null ? current.revision : current.revision + 1;
  await sql`update km.wiki_pages set title=${current.title},revision=${revision},updated_at=now()
    where tenant_id=${tenant} and id=${page}`.execute(tx);
  await saveVersion(tx, tenant, page);
  const withdrawn = (
    await sql<{
      id: string;
      revision: number;
    }>`update km.editor_publications set withdrawn_at=now()
      where tenant_id=${tenant} and page_id=${page} and withdrawn_at is null returning id,revision`.execute(
      tx,
    )
  ).rows[0];
  if (withdrawn)
    await event(
      tx,
      tenant,
      page,
      withdrawn.id,
      withdrawn.revision,
      "withdrawn",
    );
  const publication = randomUUID();
  await sql`insert into km.editor_publications(tenant_id,page_id,id,revision,published_by)
    values(${tenant},${page},${publication},${revision},${current.sent_by ?? source.created_by})`.execute(
    tx,
  );
  await event(tx, tenant, page, publication, revision, "published");
  await sql`update km.ingest_objects set status='ready',error=null,version=pending_version,
      pending_version=null,pending_attachment=null,unread_pages=${unreadPages},attempts=0,changed_at=now()
    where tenant_id=${tenant} and source_id=${source.id} and remote_key=${key}`.execute(
    tx,
  );
  await sql`delete from km.ingest_progress where tenant_id=${tenant} and source_id=${source.id}
    and remote_key=${key} and attachment_id<>${attachment}`.execute(tx);
  await sql`insert into km.identity_audit(tenant_id,actor_id,action,outcome,resource_id)
    values(${tenant},null,'sources.document.publish','success',${page})`.execute(
    tx,
  );
  return true;
}

// Keeps the earlier version, if any, and records why the new one is not used.
export async function rejectDocument(
  tx: TenantTransaction,
  tenant: string,
  source: string,
  key: string,
  attachment: string,
  status: "error" | "blocked",
  error: string,
) {
  await lock(tx, tenant);
  const current = await staged(tx, tenant, source, key, attachment);
  if (!current) return false;
  await discard(tx, tenant, attachment);
  await sql`update km.ingest_objects set status=${status},error=${error},pending_attachment=null,changed_at=now()
    where tenant_id=${tenant} and source_id=${source} and remote_key=${key}`.execute(
    tx,
  );
  await sql`insert into km.identity_audit(tenant_id,actor_id,action,outcome,resource_id)
    values(${tenant},null,${"sources.document." + status},'denied',${current.page_id})`.execute(
    tx,
  );
  return true;
}

// Erases documents and every stored version. Answers that used them close.
export async function purgeDocuments(
  tx: TenantTransaction,
  tenant: string,
  source: string,
  keys: string[] | null,
) {
  await lock(tx, tenant);
  await sql`with erased as (
      select s.tenant_id,s.space_id,s.provider,${originScope} target,o.remote_key,o.page_id,
        array_remove(array[nullif(o.version,''),o.pending_version],null) versions,
        exists(select from km.identity_grants g where (g.tenant_id,g.resource_id)=(o.tenant_id,o.page_id) and g.effect='deny')
          or r.classification<>p.classification restricted
      from km.ingest_objects o join km.ingest_sources s on (s.tenant_id,s.id)=(o.tenant_id,o.source_id)
      join km.identity_resources r on (r.tenant_id,r.id)=(o.tenant_id,o.page_id)
      join km.identity_resources p on (p.tenant_id,p.id)=(s.tenant_id,s.space_id)
      where o.tenant_id=${tenant} and o.source_id=${source}
        and (${keys}::text[] is null or o.remote_key=any(${keys}::text[]))
    ), replaced as (
      delete from km.ingest_restricted_files f using erased e
        where (f.tenant_id,f.inherited_by)=(e.tenant_id,e.page_id)
          -- A copy under another name does not speak for the original file.
          and (f.space_id,f.provider,f.target,f.remote_key)=(e.space_id,e.provider,e.target,e.remote_key)
        returning e.page_id,f.versions
    ) insert into km.ingest_restricted_files(tenant_id,space_id,provider,target,remote_key,versions,page_id)
      select tenant_id,space_id,provider,target,remote_key,
        -- A file erased before it was read has no content of its own to
        -- remember, so what the earlier record knew stays.
        array(select v from unnest(versions) v where v not like 'upload:%'
          union select v from replaced r,unnest(r.versions) v where r.page_id=erased.page_id),
        page_id from erased where restricted`.execute(tx);
  const removed = (
    await sql<{
      page_id: string | null;
    }>`delete from km.ingest_objects where tenant_id=${tenant} and source_id=${source}
      and (${keys}::text[] is null or remote_key=any(${keys}::text[])) returning page_id`.execute(
      tx,
    )
  ).rows;
  const pages = removed.flatMap(({ page_id }) => (page_id ? [page_id] : []));
  if (!pages.length) return [];
  await sql`insert into km.wiki_tombstones(tenant_id,id)
    select ${tenant},id from unnest(${pages}::uuid[]) t(id) on conflict do nothing`.execute(
    tx,
  );
  await sql`delete from km.wiki_relations where tenant_id=${tenant}
    and (source_id=any(${pages}::uuid[]) or target_id=any(${pages}::uuid[]))`.execute(
    tx,
  );
  const files = (
    await sql<{
      id: string;
    }>`delete from km.wiki_attachments where tenant_id=${tenant}
      and page_id=any(${pages}::uuid[]) returning id`.execute(tx)
  ).rows;
  await sql`delete from km.wiki_pages where tenant_id=${tenant} and id=any(${pages}::uuid[])`.execute(
    tx,
  );
  await sql`update km.organizations set policy_epoch=policy_epoch+1 where tenant_id=${tenant}`.execute(
    tx,
  );
  await sql`insert into km.identity_audit(tenant_id,actor_id,action,outcome,resource_id)
    select ${tenant},null,'sources.document.remove','success',id from unnest(${pages}::uuid[]) t(id)`.execute(
    tx,
  );
  return files.map(({ id }) => id);
}

export const fileDigest = (bytes: Buffer) =>
  createHash("sha256").update(bytes).digest("hex");
