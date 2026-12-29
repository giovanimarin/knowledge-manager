import { extract, type Attachment } from "./extract.js";
import { advanceReading, sliceSegments, storedSlices } from "./readings.js";
import {
  recordStage,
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
  source_id: string | null;
  remote_key: string | null;
  sent_by: string | null;
  recovered: boolean;
};
type Chunk = ReturnType<typeof segments>[number];

// A long document is prepared in parts of this duration. Each part is kept, so
// other documents advance in between and a restart does not begin again.
const partMs = 15000;

const storeVectors = async (
  tx: TenantTransaction,
  tenant: string,
  profile: string,
  vectors: Map<string, string>,
) => {
  if (vectors.size)
    await sql`insert into km.ingest_vectors
      select ${tenant},${profile},v.digest,v.vector::public.vector
      from unnest(${[...vectors.keys()]}::text[],${[...vectors.values()]}::text[]) v(digest,vector)
      on conflict do nothing`.execute(tx);
};

const storeChunks = (
  tx: TenantTransaction,
  tenant: string,
  page: string,
  profile: string,
  chunks: Chunk[],
  attachments: Set<string>,
) =>
  sql`insert into km.ingest_chunks(tenant_id,page_id,id,block_id,ordinal,start_offset,end_offset,heading,kind,content,digest,profile,attachment_id)
    select ${tenant},${page},c.id,c.block,c.ordinal,c.first,c.last,array(select jsonb_array_elements_text(c.heading)),
      c.kind,c.content,c.digest,${profile},c.attachment
    from jsonb_to_recordset(${JSON.stringify(
      chunks.map((chunk) => ({
        id: chunk.id,
        block: chunk.blockId,
        ordinal: chunk.ordinal,
        first: chunk.start,
        last: chunk.end,
        heading: chunk.heading,
        kind: chunk.kind,
        content: chunk.content,
        digest: chunk.digest,
        attachment: attachments.has(chunk.blockId) ? chunk.blockId : null,
      })),
    )}::jsonb) c(id text,block uuid,ordinal int,first int,last int,heading jsonb,kind text,content text,digest text,attachment uuid)`.execute(
    tx,
  );

const eligible = async (
  tx: TenantTransaction,
  tenant: string,
  page: string,
  publication: string,
) =>
  (
    await sql`
    select 1 from km.editor_publications p
    join km.wiki_pages w on (w.tenant_id,w.id)=(p.tenant_id,p.page_id)
    join km.organizations o on o.tenant_id=p.tenant_id
    where p.tenant_id=${tenant} and p.page_id=${page} and p.id=${publication}
      and p.withdrawn_at is null and (p.expires_at is null or p.expires_at>clock_timestamp())
      and w.deleted_batch is null and o.state='active'
      and not ${unhomologatedLineage(tenant, page)}
      and not exists(select from km.ingest_origin_denials d where (d.tenant_id,d.page_id)=(p.tenant_id,p.page_id))
  `.execute(tx)
  ).rows.length > 0;

const nameOf = (publication: Publication, attachment: string) => ({
  source: publication.source_id!,
  key: publication.remote_key!,
  attachment,
});

// Divides a file that was read in slices. Its excerpts answer by their words
// at once, and each part prepared later also answers by meaning.
async function divide(
  tx: TenantTransaction,
  tenant: string,
  page: string,
  current: Publication,
  file: Attachment,
  profile: string,
) {
  // The text is only missing for a file prepared before this process existed.
  const reading = await advanceReading((run) => run(tx), tenant, {
    page,
    attachment: file.id,
    filename: file.filename,
  });
  await sql`delete from km.ingest_generations where tenant_id=${tenant} and page_id=${page}`.execute(
    tx,
  );
  await sql`insert into km.ingest_generations(tenant_id,page_id,publication_id,revision,profile)
    values(${tenant},${page},${current.id},${current.revision},${profile})`.execute(
    tx,
  );
  const only = new Set([file.id]);
  let total = 0;
  if (!current.source_id) {
    const written = segments(
      current.title,
      current.blocks.length
        ? current.blocks
        : [{ id: page, text: current.content }],
    );
    for (const chunk of written) chunk.ordinal = total++;
    await storeChunks(tx, tenant, page, profile, written, only);
  }
  for await (const slice of storedSlices(tx, tenant, file.id)) {
    const chunks = sliceSegments(current.title, file.filename, slice);
    for (const chunk of chunks) chunk.ordinal = total++;
    await storeChunks(tx, tenant, page, profile, chunks, only);
  }
  // Hold the wiki mutation lock only while revalidating and committing. It
  // comes before any record tied to the document, in the order of an exclusion.
  await sql`select pg_advisory_xact_lock(71189004,hashtext(${tenant}))`.execute(
    tx,
  );
  const clean =
    await sql`select from km.ingest_clean_files where page_id=${page}
      and publication_id=${current.id} and id=${file.id}`.execute(tx);
  if (!clean.rows.length || !(await eligible(tx, tenant, page, current.id))) {
    await sql`delete from km.ingest_generations where tenant_id=${tenant} and page_id=${page}`.execute(
      tx,
    );
    return false;
  }
  await recordVersion(
    tx,
    tenant,
    page,
    current.id,
    current.blocks.length
      ? current.blocks
      : [{ id: page, text: current.content }],
    [],
    reading.characters > 0,
    [file.id],
  );
  await recordStage(tx, tenant, nameOf(current, file.id), {
    name: "split",
    done: total,
    total,
    unit: "excerpts",
    finished: true,
  });
  await recordStage(tx, tenant, nameOf(current, file.id), {
    name: "meaning",
    done: 0,
    total,
    unit: "excerpts",
  });
  await sql`delete from km.ingest_readings where tenant_id=${tenant} and attachment_id=${file.id}`.execute(
    tx,
  );
  return true;
}

// Prepares the search by meaning for some excerpts, from the first page on.
// Returns false when there are parts left.
async function understand(
  tx: TenantTransaction,
  tenant: string,
  page: string,
  current: Publication,
  file: Attachment,
) {
  const embedding = await currentEmbedding(tx);
  const { profile } = embedding;
  const until = Date.now() + partMs;
  const stage = (done: number, total: number, finished: boolean) =>
    recordStage(tx, tenant, nameOf(current, file.id), {
      name: "meaning",
      done,
      total,
      unit: "excerpts",
      finished,
    });
  for (;;) {
    const pending = (
      await sql<{ digest: string; content: string }>`select c.digest,c.content
        from km.ingest_chunks c where c.tenant_id=${tenant} and c.page_id=${page}
          and not exists(select from km.ingest_vectors v
            where (v.tenant_id,v.profile,v.digest)=(c.tenant_id,${profile},c.digest))
        order by c.ordinal limit 256`.execute(tx)
    ).rows;
    const vectors = new Map<string, string>();
    for (const { digest, content } of pending) {
      if (vectors.has(digest)) continue;
      if (Date.now() > until) break;
      vectors.set(
        digest,
        "[" + (await embedding.vector(content)).join(",") + "]",
      );
    }
    await storeVectors(tx, tenant, profile, vectors);
    const late = Date.now() > until;
    if (pending.length && !late) continue;
    const { done, total } = (
      await sql<{
        done: number;
        total: number;
      }>`select count(v.digest)::int done,count(*)::int total
        from km.ingest_chunks c left join km.ingest_vectors v
          on (v.tenant_id,v.profile,v.digest)=(c.tenant_id,${profile},c.digest)
        where c.tenant_id=${tenant} and c.page_id=${page}`.execute(tx)
    ).rows[0]!;
    const finished = done === total;
    await stage(done, total, finished);
    if (!finished) return false;
    return true;
  }
}

// Returns false when there are parts left to prepare.
async function synchronize(tx: TenantTransaction, tenant: string, job: Job) {
  const current = (
    await sql<Publication>`
    select p.id,p.revision,v.title,v.content,v.blocks,w.source_id is not null from_source,
      s.source_id,s.remote_key,s.sent_by,
      exists(select from km.recovery_copies c
        where (c.tenant_id,c.copy_page_id)=(p.tenant_id,p.page_id) and c.uploaded) recovered
    from km.editor_publications p join km.editor_versions v using (tenant_id,page_id,revision)
    join km.wiki_pages w on (w.tenant_id,w.id)=(p.tenant_id,p.page_id)
    join km.organizations o on o.tenant_id=p.tenant_id
    left join lateral (select f.source_id,f.remote_key,f.sent_by from km.ingest_objects f
      where (f.tenant_id,f.page_id)=(p.tenant_id,p.page_id) and f.state='direct' limit 1) s on true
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
  const files = (
    await sql<Attachment>`select id,filename,content_type,bytes,digest from km.ingest_clean_files
    where page_id=${job.page_id} and publication_id=${current.id} order by id limit 50`.execute(
      tx,
    )
  ).rows;
  const [sent] = files;
  // A sent file that came back from a backup may have any size too.
  if (
    sent &&
    (current.source_id || (current.recovered && files.length === 1))
  ) {
    if (present?.publication_id !== current.id)
      if (!(await divide(tx, tenant, job.page_id, current, sent, profile)))
        return true;
    return understand(tx, tenant, job.page_id, current, sent);
  }
  if (job.kind !== "reprocess" && present?.publication_id === current.id)
    return true;
  const blocks = current.blocks.length
    ? current.blocks
    : [{ id: job.page_id, text: current.content }];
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
  if (!(await eligible(tx, tenant, job.page_id, current.id))) return true;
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
  await storeChunks(
    tx,
    tenant,
    job.page_id,
    profile,
    chunks.map((chunk, ordinal) => ({ ...chunk, ordinal })),
    attachments,
  );
  await recordVersion(tx, tenant, job.page_id, current.id, blocks, texts);
  return true;
}

// Tells who sent a file that took long. A quick one is ready before the person
// leaves the page.
const announceReady = (tx: TenantTransaction, tenant: string, page: string) =>
  sql`select km.record_channel_notice(o.tenant_id,o.sent_by,'file-ready:'||p.attachment_id,'sync',false,o.page_id)
    from km.ingest_objects o join km.ingest_progress p on (p.tenant_id,p.source_id,p.remote_key)=(o.tenant_id,o.source_id,o.remote_key)
    where o.tenant_id=${tenant} and o.page_id=${page} and o.sent_by is not null and o.status='ready'
    group by o.tenant_id,o.sent_by,o.page_id,p.attachment_id
    having bool_and(p.finished_at is not null) and bool_or(p.stage='meaning')
      and min(p.started_at)<clock_timestamp()-interval '2 minutes'`.execute(tx);

const swept = new Map<string, number>();
const advanced = new Map<string, number>();
const recorded = new Map<string, number>();

// Returns whether a document was processed, so the caller can go on.
async function runTenant(dependencies: Dependencies, tenant: string) {
  let attempted: Job | undefined;
  let earlier = false;
  let waiting = false;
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
        await sql`select from km.organizations where tenant_id=${tenant} and state='active' and billing_stage<>'read_only'`.execute(
          tx,
        );
      if (!active.rows.length) return;
      const job =
        // What was just published does not wait for a whole base being prepared
        // again, nor for the rest of a long file.
        (
          await sql<Job>`select id,page_id,publication_id,kind from km.ingest_jobs
        where status='queued' and next_at<=now() order by (kind='withdrawn') desc,
          (kind='reprocess' or last_error is not distinct from 'in_parts'),next_at,id limit 1`.execute(
            tx,
          )
        ).rows[0];
      // The history of versions takes turns with a base being prepared again.
      const history =
        job?.kind === "reprocess" &&
        Date.now() - (recorded.get(tenant) ?? 0) > 5000;
      if (job && !history) {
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
        waiting = history;
        const until = Date.now() + 3000;
        while (Date.now() < until && (await recordEarlier(tx, tenant)))
          earlier = true;
        recorded.set(tenant, Date.now());
      }
    });
    // Runs apart, because a large index takes time to clean and publishing
    // holds the lock that people need to edit documents.
    // The person comes before the wiki, in the order of every request.
    if (attempted) {
      const { page_id } = attempted;
      await dependencies.inTenant(tenant, (tx) =>
        announceReady(tx, tenant, page_id),
      );
    }
    await dependencies.inTenant(tenant, async (tx) => {
      const lock = (
        await sql<{
          locked: boolean;
        }>`select pg_try_advisory_xact_lock(71189005,hashtext(${tenant})) locked`.execute(
          tx,
        )
      ).rows[0];
      const active =
        await sql`select from km.organizations where tenant_id=${tenant} and state='active' and billing_stage<>'read_only'`.execute(
          tx,
        );
      if (!lock?.locked || !active.rows.length) return;
      await sql`delete from km.ingest_generations g where not exists
        (select 1 from km.ingest_eligible e where (e.tenant_id,e.page_id)=(g.tenant_id,g.page_id))`.execute(
        tx,
      );
      // Starts from the files, which are few, and not from their excerpts.
      await sql`delete from km.ingest_chunks c using (
          select g.tenant_id,g.page_id,p.attachment_id from km.ingest_generations g
          join km.ingest_publication_files p using(tenant_id,page_id,publication_id)
          where not exists(select 1 from km.ingest_clean_files f where (f.tenant_id,f.page_id,f.publication_id,f.id)
            =(p.tenant_id,p.page_id,p.publication_id,p.attachment_id))) gone
        where (c.tenant_id,c.page_id,c.attachment_id)=(gone.tenant_id,gone.page_id,gone.attachment_id)`.execute(
        tx,
      );
      // Preparing a new index takes a while in each round. Documents waiting go
      // first, but do not stop it.
      const idle = !attempted && !waiting;
      if (idle || Date.now() - (advanced.get(tenant) ?? 0) > 30000) {
        await advanceProfile(tx, tenant);
        advanced.set(tenant, Date.now());
      }
      // Comparing every vector is slow in a large index, so it is not done in
      // each round without work or while a base is prepared again.
      const again = !attempted || attempted.kind === "reprocess";
      if (again && Date.now() - (swept.get(tenant) ?? 0) < 30000) return;
      swept.set(tenant, Date.now());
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
  return attempted !== undefined || earlier || waiting;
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
