import { extract, type Attachment } from "./extract.js";
import {
  sql,
  unhomologatedLineage,
  type Dependencies,
  type TenantTransaction,
} from "@km/foundation";
import { advanceProfile, currentEmbedding } from "./profiles.js";
import { segments, type Block } from "./segments.js";
import { recordEarlier, recordVersion } from "./versions.js";

type Job = {
  id: string;
  page_id: string;
  publication_id: string | null;
  kind: string;
};
type Publication = {
  id: string;
  revision: number;
  title: string;
  content: string;
  blocks: Block[];
  from_source: boolean;
};

// A long document is prepared in parts of this duration. Each part is kept, so
// other documents advance in between and a restart does not begin again.
const partMs = 15000;

const storeVectors = async (
  tx: TenantTransaction,
  tenant: string,
  profile: string,
  vectors: Map<string, string>,
) => {
  for (const [digest, vector] of vectors)
    await sql`insert into km.ingest_vectors values(${tenant},${profile},${digest},${vector}::public.vector)
      on conflict do nothing`.execute(tx);
};

// Returns false when there are parts left to prepare.
async function synchronize(tx: TenantTransaction, tenant: string, job: Job) {
  const current = (
    await sql<Publication>`
    select p.id,p.revision,v.title,v.content,v.blocks,w.source_id is not null from_source
    from km.editor_publications p join km.editor_versions v using (tenant_id,page_id,revision)
    join km.wiki_pages w on (w.tenant_id,w.id)=(p.tenant_id,p.page_id)
    join km.organizations o on o.tenant_id=p.tenant_id
    where p.tenant_id=${tenant} and p.page_id=${job.page_id}
      and p.withdrawn_at is null and (p.expires_at is null or p.expires_at>clock_timestamp())
      and w.deleted_batch is null and o.state='active'
      and not ${unhomologatedLineage(tenant, job.page_id)}
      and not exists(select from km.ingest_origin_denials d where (d.tenant_id,d.page_id)=(p.tenant_id,p.page_id))
  `.execute(tx)
  ).rows[0];
  if (!current) {
    await sql`delete from km.ingest_generations where tenant_id=${tenant} and page_id=${job.page_id}`.execute(
      tx,
    );
    return true;
  }
  if (
    job.kind !== "reprocess" &&
    (job.kind === "withdrawn" || job.publication_id !== current.id)
  )
    return true;
  const embedding = await currentEmbedding(tx);
  const profile = embedding.profile;
  const present = (
    await sql<{
      publication_id: string;
    }>`select publication_id from km.ingest_generations
    where profile=${profile} and page_id=${job.page_id}`.execute(tx)
  ).rows[0];
  if (job.kind !== "reprocess" && present?.publication_id === current.id)
    return true;
  const blocks = current.blocks.length
    ? current.blocks
    : [{ id: job.page_id, text: current.content }];
  const files = (
    await sql<Attachment>`select id,filename,content_type,bytes,digest from km.ingest_clean_files
    where page_id=${job.page_id} and publication_id=${current.id} order by id limit 50`.execute(
      tx,
    )
  ).rows;
  const derived = [];
  const attachments = new Set<string>();
  const texts: Block[] = [];
  for (const file of files) {
    const block = await extract(file, tenant);
    if (block) {
      attachments.add(file.id);
      texts.push(block);
      derived.push(
        ...segments(current.from_source ? current.title : file.filename, [
          block,
        ]),
      );
    }
  }
  const chunks = [...segments(current.title, blocks), ...derived];
  const vectors = new Map<string, string>();
  const started = Date.now();
  for (const chunk of chunks) {
    if (vectors.has(chunk.digest)) continue;
    if (
      (
        await sql`select 1 from km.ingest_vectors where profile=${profile} and digest=${chunk.digest}`.execute(
          tx,
        )
      ).rows.length
    )
      continue;
    if (Date.now() - started > partMs) {
      await storeVectors(tx, tenant, profile, vectors);
      return false;
    }
    vectors.set(
      chunk.digest,
      "[" + (await embedding.vector(chunk.content)).join(",") + "]",
    );
  }
  // Hold the wiki mutation lock only while revalidating and committing derivatives.
  await sql`select pg_advisory_xact_lock(71189004,hashtext(${tenant}))`.execute(
    tx,
  );
  const eligible = (
    await sql`
    select 1 from km.editor_publications p
    join km.wiki_pages w on (w.tenant_id,w.id)=(p.tenant_id,p.page_id)
    join km.organizations o on o.tenant_id=p.tenant_id
    where p.tenant_id=${tenant} and p.page_id=${job.page_id} and p.id=${current.id}
      and p.withdrawn_at is null and (p.expires_at is null or p.expires_at>clock_timestamp())
      and w.deleted_batch is null and o.state='active'
      and not ${unhomologatedLineage(tenant, job.page_id)}
      and not exists(select from km.ingest_origin_denials d where (d.tenant_id,d.page_id)=(p.tenant_id,p.page_id))
  `.execute(tx)
  ).rows.length;
  if (!eligible) return true;
  const surviving = (
    await sql<{ id: string }>`select id from km.ingest_clean_files
    where page_id=${job.page_id} and publication_id=${current.id} order by id limit 50`.execute(
      tx,
    )
  ).rows;
  if (
    surviving.length !== files.length ||
    files.some((file, index) => file.id !== surviving[index]?.id)
  )
    throw new Error("Publication attachments changed before activation");
  await storeVectors(tx, tenant, profile, vectors);
  await sql`delete from km.ingest_generations where tenant_id=${tenant} and page_id=${job.page_id}`.execute(
    tx,
  );
  await sql`insert into km.ingest_generations(tenant_id,page_id,publication_id,revision,profile)
    values(${tenant},${job.page_id},${current.id},${current.revision},${profile})`.execute(
    tx,
  );
  for (const [ordinal, chunk] of chunks.entries()) {
    await sql`insert into km.ingest_chunks values(${tenant},${job.page_id},${chunk.id},${chunk.blockId},${ordinal},
      ${chunk.start},${chunk.end},${chunk.heading}::text[],${chunk.kind},${chunk.content},${chunk.digest},${profile},
      ${attachments.has(chunk.blockId) ? chunk.blockId : null})`.execute(tx);
  }
  await recordVersion(tx, tenant, job.page_id, current.id, blocks, texts);
  return true;
}

// Returns whether a document was processed, so the caller can go on.
async function runTenant(dependencies: Dependencies, tenant: string) {
  let attempted: Job | undefined;
  let earlier = false;
  try {
    await dependencies.inTenant(tenant, async (tx) => {
      const lock = (
        await sql<{
          locked: boolean;
        }>`select pg_try_advisory_xact_lock(71189005,hashtext(${tenant})) locked`.execute(
          tx,
        )
      ).rows[0];
      if (!lock?.locked) return;
      // A suspended organization answers nothing, but keeps its index for when it
      // returns. Its pending work waits until then.
      const active =
        await sql`select from km.organizations where tenant_id=${tenant} and state='active'`.execute(
          tx,
        );
      if (!active.rows.length) return;
      const job = (
        await sql<Job>`select id,page_id,publication_id,kind from km.ingest_jobs
        where status='queued' and next_at<=now() order by (kind='withdrawn') desc,next_at,id limit 1`.execute(
          tx,
        )
      ).rows[0];
      if (job) {
        attempted = job;
        if (await synchronize(tx, tenant, job))
          await sql`update km.ingest_jobs set status='done',finished_at=now(),attempts=attempts+1,last_error=null where id=${job.id}`.execute(
            tx,
          );
        // A finished part is progress, so earlier failures no longer count.
        else
          await sql`update km.ingest_jobs set next_at=clock_timestamp(),attempts=0,last_error='in_parts' where id=${job.id}`.execute(
            tx,
          );
      } else {
        const until = Date.now() + 3000;
        while (Date.now() < until && (await recordEarlier(tx, tenant)))
          earlier = true;
      }
    });
    // Runs apart, because a large index takes time to clean and publishing
    // holds the lock that people need to edit documents.
    await dependencies.inTenant(tenant, async (tx) => {
      const lock = (
        await sql<{
          locked: boolean;
        }>`select pg_try_advisory_xact_lock(71189005,hashtext(${tenant})) locked`.execute(
          tx,
        )
      ).rows[0];
      const active =
        await sql`select from km.organizations where tenant_id=${tenant} and state='active'`.execute(
          tx,
        );
      if (!lock?.locked || !active.rows.length) return;
      await sql`delete from km.ingest_generations g where not exists
        (select 1 from km.ingest_eligible e where (e.tenant_id,e.page_id)=(g.tenant_id,g.page_id))`.execute(
        tx,
      );
      await sql`delete from km.ingest_chunks c using km.ingest_generations g
        where (c.tenant_id,c.page_id)=(g.tenant_id,g.page_id) and c.attachment_id is not null
        and not exists(select 1 from km.ingest_clean_files f where (f.tenant_id,f.page_id,f.publication_id,f.id)
          =(c.tenant_id,c.page_id,g.publication_id,c.attachment_id))`.execute(
        tx,
      );
      await advanceProfile(tx, tenant);
      // Parts of a document still being prepared are not leftovers.
      await sql`delete from km.ingest_vectors v where not exists
        (select from km.ingest_jobs j where j.tenant_id=v.tenant_id and j.status='queued'
          and j.last_error='in_parts') and not exists
        (select from km.ingest_chunks c where (c.tenant_id,c.digest)=(v.tenant_id,v.digest)
          and (c.profile=v.profile or exists(select from km.ingest_profiles p where p.state='building'
            and p.tenant_id=v.tenant_id and v.profile='tenant-v'||p.version)))`.execute(
        tx,
      );
    });
  } catch (error) {
    if (!attempted) throw error;
    const job = attempted;
    await dependencies.inTenant(tenant, async (tx) => {
      await sql`select pg_advisory_xact_lock(71189005,hashtext(${tenant}))`.execute(
        tx,
      );
      await sql`update km.ingest_jobs set attempts=attempts+1,
        status=case when attempts>=4 then 'failed' else 'queued' end,
        next_at=now()+make_interval(secs=>power(2,attempts)::int),
        finished_at=case when attempts>=4 then now() end,
        last_error=case when attempts<4 and last_error='in_parts' then last_error else 'processing_failed' end
        where id=${job.id} and status='queued'`.execute(tx);
    });
  }
  return attempted !== undefined || earlier;
}

export function runIngestion(dependencies: Dependencies) {
  let active: Promise<void> | undefined;
  let cursor = "";
  let stopped = false;
  const timer = setInterval(() => {
    if (active) return;
    active = (async () => {
      const tenants = (
        await sql<{ tenant_id: string }>`
        select tenant_id from km.ingest_tenants
        order by (tenant_id::text<=${cursor}),tenant_id limit 16
      `.execute(dependencies.database)
      ).rows;
      for (const { tenant_id } of tenants) {
        cursor = tenant_id;
        // A few documents each, so a large source does not hold the others back.
        const until = Date.now() + 10000;
        while (Date.now() < until && !stopped)
          if (!(await runTenant(dependencies, tenant_id))) break;
      }
    })()
      .catch(() =>
        console.error(
          JSON.stringify({ service: "worker", event: "ingestion_poll_failed" }),
        ),
      )
      .finally(() => {
        active = undefined;
      });
  }, 650);
  return async () => {
    stopped = true;
    clearInterval(timer);
    await active;
  };
}
