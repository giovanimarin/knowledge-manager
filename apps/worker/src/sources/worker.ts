import { randomUUID } from "node:crypto";
import {
  directProviders,
  fileDigest,
  finalizeDocument,
  mayStillPublish,
  purgeDocuments,
  putObject,
  readObject,
  rejectDocument,
  removeObject,
  scanAttachment,
  sourceCredential,
  sourceFileProblem,
  sourceFileType,
  sql,
  stageDocument,
  unseal,
  type Dependencies,
} from "@km/foundation";
import { extract, ExtractError } from "../ingestion/extract.js";
import { drive } from "./drive.js";
import { gcs } from "./gcs.js";
import { github } from "./github.js";
import { SourceProblem, type Connected, type Provider } from "./provider.js";

const minute = 60000;
const interval = 15 * minute;
const maxAttempts = 5;

type Source = Connected & {
  id: string;
  space_id: string;
  created_by: string;
  provider: string;
  access_state: string;
  credential_version: number;
  sync_attempts: number;
  sync_error: string | null;
};
type Work = Source & {
  remote_key: string;
  title: string;
  url: string | null;
  pending_version: string;
  pending_attachment: string | null;
  attempts: number;
};

const sourceColumns = sql`s.id,s.space_id,s.created_by,s.provider,s.target,s.branch,s.folder,s.credential,
  s.cursor,s.native_cursor,s.access_state,s.credential_version,s.sync_attempts,s.sync_error`;

const providers: Record<string, Provider> = {
  github: github(),
  gcs: gcs(),
  drive: drive(),
};

export const running = (tenant: string) =>
  sql`s.direct and s.revoked_at is null and s.provider=any(${directProviders(tenant)}::text[])
    -- A connection pauses when the person who made it leaves, or when its space
    -- starts to require the approval of someone else.
    and (s.provider='upload' or (
      exists(select from km.memberships m where (m.tenant_id,m.id)=(s.tenant_id,s.created_by)
        and m.state='active' and (m.guest_until is null or m.guest_until>now()))
      and not exists(select from km.editor_space_policy e
        where (e.tenant_id,e.space_id)=(s.tenant_id,s.space_id) and e.approval_required)))
    and exists(select from km.organizations t where t.tenant_id=s.tenant_id and t.state='active')
    and exists(select from km.wiki_spaces w where (w.tenant_id,w.id)=(s.tenant_id,s.space_id)
      and w.deleted_batch is null)`;

// What a person sent is checked again when it is published: the space may have
// started to require approval, or the person may have left meanwhile.
export const publishable = (tenant: string) =>
  sql`${running(tenant)} and (s.provider<>'upload' or (
    not exists(select from km.editor_space_policy e
      where (e.tenant_id,e.space_id)=(s.tenant_id,s.space_id) and e.approval_required)
    and exists(select from km.memberships m where (m.tenant_id,m.id)=(o.tenant_id,coalesce(o.sent_by,s.created_by))
      and m.state='active' and (m.guest_until is null or m.guest_until>now()))))`;

async function opened<T extends Source>(tenant: string, source: T) {
  if (!source.credential) return source;
  try {
    return {
      ...source,
      credential: await unseal(
        source.credential,
        sourceCredential(tenant, source.id),
      ),
    };
  } catch {
    throw new SourceProblem("key_rejected", true);
  }
}

export class SourceWorker {
  constructor(
    private readonly dependencies: Dependencies,
    private readonly connected = providers,
  ) {}

  private claimDocument(tenant: string) {
    return this.dependencies.inTenant(
      tenant,
      async (tx) =>
        (
          await sql<Work>`update km.ingest_objects o set next_at=now()+interval '5 minutes',attempts=o.attempts+1
            from km.ingest_sources s where (s.tenant_id,s.id)=(o.tenant_id,o.source_id)
            and (o.tenant_id,o.source_id,o.remote_key)=(
              select w.tenant_id,w.source_id,w.remote_key from km.ingest_objects w
              join km.ingest_sources s on (s.tenant_id,s.id)=(w.tenant_id,w.source_id)
              where w.tenant_id=${tenant} and w.state='direct' and w.status='processing' and w.next_at<=now()
                and s.access_state='ok' and ${running(tenant)}
              order by w.next_at,w.remote_key limit 1 for update of w skip locked)
            returning ${sourceColumns},o.remote_key,o.title,o.url,o.pending_version,o.pending_attachment,o.attempts`.execute(
            tx,
          )
        ).rows[0],
    );
  }

  private claimSource(tenant: string) {
    return this.dependencies.inTenant(
      tenant,
      async (tx) =>
        (
          await sql<Source>`update km.ingest_sources s set next_sync_at=now()+interval '10 minutes'
            where (s.tenant_id,s.id)=(select s.tenant_id,s.id from km.ingest_sources s
              where s.tenant_id=${tenant} and s.next_sync_at<=now() and s.provider<>'upload'
                and ${running(tenant)} order by s.next_sync_at,s.id limit 1 for update skip locked)
            returning ${sourceColumns}`.execute(tx)
        ).rows[0],
    );
  }

  // A connection whose owner left or lost the permission no longer checks its
  // origin. After a day without checking, its content stops answering. It comes
  // back when someone takes over and the origin confirms the access.
  async hideUnchecked(tenant: string) {
    await this.dependencies.inTenant(tenant, async (tx) => {
      const { rows } =
        await sql<Source>`select ${sourceColumns} from km.ingest_sources s
        where s.tenant_id=${tenant} and s.direct and s.provider<>'upload' and s.revoked_at is null
          and s.access_state='ok' and s.synced_at<now()-interval '24 hours' for update skip locked`.execute(
          tx,
        );
      for (const source of rows) {
        const owner =
          await sql`select from km.memberships where tenant_id=${tenant} and id=${source.created_by}
            and state='active' and (guest_until is null or guest_until>now())`.execute(
            tx,
          );
        if (
          owner.rows.length &&
          (await mayStillPublish(
            tx,
            tenant,
            source.created_by,
            source.space_id,
            true,
          ))
        )
          continue;
        await sql`update km.ingest_sources set access_state='denied'
          where tenant_id=${tenant} and id=${source.id}`.execute(tx);
        await this.accessChanged(tx, tenant, source, "denied");
      }
    });
  }

  // Runs one piece of work. Returns false when the tenant has nothing to do.
  async step(tenant: string) {
    await this.hideUnchecked(tenant);
    const document = await this.claimDocument(tenant);
    if (document) {
      try {
        await this.document(tenant, document);
      } catch (error) {
        await this.documentFailed(tenant, document, error);
      }
      return true;
    }
    const source = await this.claimSource(tenant);
    if (!source) return false;
    try {
      await this.synchronize(tenant, source);
    } catch (error) {
      await this.sourceFailed(
        tenant,
        source,
        error instanceof SourceProblem
          ? error
          : new SourceProblem("unavailable"),
      );
    }
    return true;
  }

  // A connection reads in the name of who made it. Without the permission to
  // publish, it pauses until someone who has it takes over.
  private async requireOwner(tenant: string, source: Source) {
    const allowed = await this.dependencies.inTenant(tenant, (tx) =>
      mayStillPublish(tx, tenant, source.created_by, source.space_id, true),
    );
    if (!allowed) throw new SourceProblem("owner_access", false, 5 * minute);
  }

  private async document(tenant: string, work: Work) {
    if (work.provider !== "upload") await this.requireOwner(tenant, work);
    const key = work.remote_key;
    // The key may be only a code. The title always ends with the file name.
    const filename = (work.provider === "drive" ? work.title : key)
      .split("/")
      .at(-1)!
      .slice(-180);
    let attachment = work.pending_attachment;
    let bytes: Buffer;
    if (attachment) bytes = await readObject(tenant, attachment);
    else {
      const provider = this.connected[work.provider];
      if (!provider) throw new Error("Unknown provider");
      bytes = await provider.read(await opened(tenant, work), {
        key,
        version: work.pending_version,
        url: work.url,
      });
      attachment = randomUUID();
      const stored = attachment;
      await putObject(tenant, stored, bytes);
      const stale = await this.dependencies
        .inTenant(tenant, async (tx) => {
          await sql`select pg_advisory_xact_lock(71189004,hashtext(${tenant}))`.execute(
            tx,
          );
          const current =
            await sql`select from km.ingest_objects o join km.ingest_sources s
              on (s.tenant_id,s.id)=(o.tenant_id,o.source_id)
              where o.tenant_id=${tenant} and o.source_id=${work.id} and o.remote_key=${key}
                and o.pending_version=${work.pending_version} and o.pending_attachment is null
                and s.credential_version=${work.credential_version} and s.access_state='ok'
                and ${running(tenant)} for update of o,s`.execute(tx);
          if (!current.rows.length) return null;
          const loaded = (
            await sql<{ full: boolean }>`select
              coalesce((select sum(coalesce(object_size,octet_length(bytes))) from km.wiki_attachments
                where tenant_id=${tenant}),0)+${bytes.length} >
              coalesce((select storage_bytes from km.tenant_entitlements where tenant_id=${tenant}),52428800) as full`.execute(
              tx,
            )
          ).rows[0];
          if (loaded?.full) throw new SourceProblem("storage_full");
          const { stale: old } = await stageDocument(tx, tenant, work, {
            key,
            title: work.title,
            filename,
            contentType: sourceFileType(key) ?? "application/octet-stream",
            version: work.pending_version,
            url: work.url,
            attachment: stored,
            size: bytes.length,
            sha256: fileDigest(bytes),
          });
          // The claim continues below with the same number of attempts.
          await sql`update km.ingest_objects set attempts=${work.attempts},next_at=now()+interval '5 minutes'
            where tenant_id=${tenant} and source_id=${work.id} and remote_key=${key}`.execute(
            tx,
          );
          return old;
        })
        .catch(async (error: unknown) => {
          await removeObject(tenant, stored);
          throw error;
        });
      if (!stale) {
        await removeObject(tenant, stored);
        return;
      }
      for (const file of stale) await removeObject(tenant, file);
      work.pending_attachment = stored;
    }
    const verdict = await scanAttachment(bytes);
    if (verdict === "pending") {
      await this.postpone(tenant, work, "scanner_wait", 30000);
      return;
    }
    if (verdict === "rejected")
      return this.reject(tenant, work, attachment, "blocked", "infected");
    const problem = sourceFileProblem(filename, bytes);
    if (problem) return this.reject(tenant, work, attachment, "error", problem);
    let content;
    try {
      content = await extract(
        {
          id: attachment,
          filename,
          content_type: "",
          bytes,
          digest: fileDigest(bytes),
        },
        tenant,
      );
    } catch (error) {
      if (!(error instanceof ExtractError)) throw error;
      return this.reject(tenant, work, attachment, "error", error.code);
    }
    if (!content?.text.trim())
      return this.reject(tenant, work, attachment, "error", "no_text");
    const published = await this.dependencies.inTenant(tenant, async (tx) => {
      const sent = (
        await sql<{ page_id: string; sender: string }>`select page_id,
            coalesce(sent_by,${work.created_by}) sender from km.ingest_objects
          where tenant_id=${tenant} and source_id=${work.id} and remote_key=${key}
            and pending_attachment=${attachment}`.execute(tx)
      ).rows[0];
      // A connection answers for its space. A rule on one document does not stop it.
      const place = work.provider === "upload" ? sent?.page_id : work.space_id;
      if (
        !sent ||
        !place ||
        !(await mayStillPublish(
          tx,
          tenant,
          sent.sender,
          place,
          work.provider !== "upload",
        ))
      )
        return false;
      return finalizeDocument(
        tx,
        tenant,
        work,
        key,
        attachment,
        content.unread,
        publishable(tenant),
      );
    });
    if (!published && work.provider === "upload")
      await this.reject(tenant, work, attachment, "error", "not_allowed");
  }

  private async reject(
    tenant: string,
    work: Work,
    attachment: string,
    status: "error" | "blocked",
    code: string,
  ) {
    const removed = await this.dependencies.inTenant(tenant, (tx) =>
      rejectDocument(
        tx,
        tenant,
        work.id,
        work.remote_key,
        attachment,
        status,
        code,
      ),
    );
    if (removed) await removeObject(tenant, attachment);
  }

  // Waiting for something outside the file does not use up its attempts.
  private postpone(tenant: string, work: Work, code: string, wait: number) {
    return this.dependencies.inTenant(tenant, async (tx) => {
      await sql`update km.ingest_objects set error=${code},attempts=${work.attempts - 1},
          next_at=now()+${wait}::int*interval '1 millisecond'
        where tenant_id=${tenant} and source_id=${work.id} and remote_key=${work.remote_key}
          and status='processing' and pending_version=${work.pending_version}`.execute(
        tx,
      );
    });
  }

  private async documentFailed(tenant: string, work: Work, error: unknown) {
    const problem = error instanceof SourceProblem ? error : null;
    if (problem?.denied) {
      await this.postpone(tenant, work, problem.code, minute);
      return this.sourceFailed(tenant, work, problem);
    }
    if (problem?.retryAfterMs)
      return this.postpone(tenant, work, problem.code, problem.retryAfterMs);
    if (!problem)
      console.error(
        JSON.stringify({
          service: "worker",
          event: "source_document_failed",
          reason: error instanceof Error ? error.name : "unknown",
        }),
      );
    const last =
      work.attempts >= maxAttempts ||
      problem?.code === "storage_full" ||
      problem?.code === "too_large";
    await this.dependencies.inTenant(tenant, async (tx) => {
      await sql`update km.ingest_objects set status=${last ? "error" : "processing"},
          error=${last ? (problem?.code ?? "failed") : null},changed_at=now(),
          next_at=now()+${Math.min(600, 5 * 3 ** work.attempts)}::int*interval '1 second'
        where tenant_id=${tenant} and source_id=${work.id} and remote_key=${work.remote_key}
          and pending_version=${work.pending_version}
          and pending_attachment is not distinct from ${work.pending_attachment}::uuid`.execute(
        tx,
      );
    });
  }

  private async sourceFailed(
    tenant: string,
    source: Source,
    problem: SourceProblem,
  ) {
    const wait = problem.denied
      ? 60 * minute
      : (problem.retryAfterMs ??
        Math.min(360, 5 * 2 ** Math.min(source.sync_attempts, 7)) * minute);
    await this.dependencies.inTenant(tenant, async (tx) => {
      const changed = (
        await sql<{ hidden: boolean }>`update km.ingest_sources s set
            sync_error=${problem.code},sync_attempts=s.sync_attempts+1,
            access_state=case when ${problem.denied} then 'denied' else s.access_state end,
            next_sync_at=now()+${wait}::int*interval '1 millisecond'
          where s.tenant_id=${tenant} and s.id=${source.id} and s.revoked_at is null
            and s.credential_version=${source.credential_version}
          returning (${problem.denied} and ${source.access_state}::text='ok') hidden`.execute(
          tx,
        )
      ).rows[0];
      if (changed?.hidden)
        await this.accessChanged(tx, tenant, source, "denied");
    });
  }

  private async accessChanged(
    tx: Parameters<Parameters<Dependencies["inTenant"]>[1]>[0],
    tenant: string,
    source: Source,
    state: "denied" | "restored",
  ) {
    await sql`update km.organizations set policy_epoch=policy_epoch+1 where tenant_id=${tenant}`.execute(
      tx,
    );
    await sql`insert into km.identity_audit(tenant_id,actor_id,action,outcome,resource_id)
      values(${tenant},null,${"sources.access." + state},${state === "denied" ? "denied" : "success"},${source.space_id})`.execute(
      tx,
    );
  }

  private async synchronize(tenant: string, claimed: Source) {
    const provider = this.connected[claimed.provider];
    if (!provider) throw new Error("Unknown provider");
    await this.requireOwner(tenant, claimed);
    const source = await opened(tenant, claimed);
    // Listing alone does not prove that the content can still be read.
    const confirm = provider.separateRead || source.access_state !== "ok";
    const listing = await provider.list(
      confirm ? { ...source, cursor: null } : source,
    );
    // One file that refuses does not prove that the access is gone.
    const samples = confirm ? (listing.files ?? []).slice(0, 3) : [];
    for (const [index, sample] of samples.entries())
      try {
        await provider.read(source, sample);
        break;
      } catch (error) {
        // A file above the limit was reached, which is what matters here.
        if (error instanceof SourceProblem && error.code === "too_large") break;
        const gone = error instanceof SourceProblem && error.denied;
        if (gone || index === samples.length - 1) throw error;
      }
    const removed = await this.dependencies.inTenant(tenant, async (tx) => {
      await sql`select pg_advisory_xact_lock(71189004,hashtext(${tenant}))`.execute(
        tx,
      );
      const live =
        await sql`select from km.ingest_sources s where s.tenant_id=${tenant} and s.id=${source.id}
        and s.credential_version=${source.credential_version} and ${running(tenant)} for update`.execute(
          tx,
        );
      if (!live.rows.length) return [];
      const files = [];
      let shared = false;
      if (listing.files) {
        const known = (
          await sql<{
            remote_key: string;
            version: string;
            pending_version: string | null;
            pending_attachment: string | null;
          }>`select remote_key,version,pending_version,pending_attachment from km.ingest_objects
            where tenant_id=${tenant} and source_id=${source.id}`.execute(tx)
        ).rows;
        const before = new Map(known.map((row) => [row.remote_key, row]));
        const present = new Set(listing.files.map(({ key }) => key));
        const gone = known
          .filter(({ remote_key }) => !present.has(remote_key))
          .map(({ remote_key }) => remote_key);
        if (gone.length)
          files.push(...(await purgeDocuments(tx, tenant, source.id, gone)));
        const stale: string[] = [];
        // Two connected folders may hold the same Drive file. It stays with the
        // first one, so that one document carries all the rules of the file.
        const twins =
          source.provider === "drive"
            ? (
                await sql<{
                  source_id: string;
                  remote_key: string;
                  readable: boolean;
                }>`select o.source_id,o.remote_key,s.access_state='ok' readable
                from km.ingest_objects o join km.ingest_sources s
                on (s.tenant_id,s.id)=(o.tenant_id,o.source_id)
                where o.tenant_id=${tenant} and o.source_id<>${source.id} and s.provider='drive'
                  and s.space_id=${source.space_id} and o.remote_key=any(${[...present]}::text[])`.execute(
                  tx,
                )
              ).rows
            : [];
        const taken = new Set(
          twins.filter((row) => row.readable).map((row) => row.remote_key),
        );
        // A folder that lost its access hands the file over, with its rules.
        for (const other of new Set(
          twins.filter((row) => !row.readable).map((row) => row.source_id),
        ))
          files.push(
            ...(await purgeDocuments(
              tx,
              tenant,
              other,
              twins
                .filter((row) => row.source_id === other)
                .map((row) => row.remote_key),
            )),
          );
        const changed = listing.files.filter(({ key, version }) => {
          const row = before.get(key);
          if (!row && taken.has(key)) {
            shared = true;
            return false;
          }
          if (row && version === (row.pending_version ?? row.version))
            return false;
          if (row?.pending_attachment) stale.push(row.pending_attachment);
          return true;
        });
        if (stale.length) {
          await sql`delete from km.wiki_attachments where tenant_id=${tenant}
            and id=any(${stale}::uuid[]) and scan_state<>'clean'`.execute(tx);
          files.push(...stale);
        }
        await sql`insert into km.ingest_objects(tenant_id,source_id,remote_key,version,state,status,title,url,pending_version)
          select ${tenant},${source.id},f.key,'','direct','processing',right(coalesce(f.name,f.key),160),f.url,f.version
          from jsonb_to_recordset(${JSON.stringify(changed)}::jsonb) f(key text,name text,version text,url text)
          on conflict(tenant_id,source_id,remote_key) do update set url=excluded.url,title=excluded.title,error=null,attempts=0,
            next_at=now(),changed_at=now(),pending_attachment=null,
            status=case when km.ingest_objects.version=excluded.pending_version then 'ready' else 'processing' end,
            pending_version=case when km.ingest_objects.version=excluded.pending_version then null
              else excluded.pending_version end`.execute(tx);
      }
      await sql`update km.ingest_sources set cursor=${shared ? null : listing.cursor},native_cursor=${listing.identity},
          title=coalesce(${listing.title ?? null},title),
          synced_at=now(),sync_attempts=0,
          sync_error=case when ${listing.files === null} then nullif(sync_error,${source.sync_error === "nothing_found" ? null : source.sync_error})
            when ${listing.files?.length === 0} then 'nothing_found' end,access_state='ok',
          skipped=case when ${listing.files !== null} then ${listing.skipped} else skipped end,
          next_sync_at=now()+${interval}::int*interval '1 millisecond'
        where tenant_id=${tenant} and id=${source.id}`.execute(tx);
      if (source.access_state !== "ok")
        await this.accessChanged(tx, tenant, source, "restored");
      return files;
    });
    for (const file of removed) await removeObject(tenant, file);
  }
}

export function runSources(dependencies: Dependencies) {
  const worker = new SourceWorker(dependencies);
  let active: Promise<void> | undefined;
  let stopped = false;
  const timer = setInterval(() => {
    if (active) return;
    active = (async () => {
      const tenants = (
        await sql<{
          tenant_id: string;
        }>`select tenant_id from km.ingest_tenants order by tenant_id`.execute(
          dependencies.database,
        )
      ).rows;
      for (const { tenant_id } of tenants)
        // A few steps each, so a large source does not hold the others back.
        for (let step = 0; step < 5 && !stopped; step++)
          if (!(await worker.step(tenant_id))) break;
    })()
      .catch((error: unknown) =>
        console.error(
          JSON.stringify({
            service: "worker",
            event: "sources_poll_failed",
            reason: error instanceof Error ? error.name : "unknown",
          }),
        ),
      )
      .finally(() => {
        active = undefined;
      });
  }, 1000);
  return async () => {
    stopped = true;
    clearInterval(timer);
    await active;
  };
}
