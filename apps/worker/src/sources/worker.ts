import { randomUUID } from "node:crypto";
import {
  finalizeDocument,
  identifyDocument,
  mayStillPublish,
  objectPath,
  purgeDocuments,
  putStream,
  readPart,
  recordStage,
  releasedSource,
  rejectDocument,
  removeObject,
  scanFile,
  scanWindow,
  sourceCredential,
  sourceFileProblem,
  sourceFileType,
  sql,
  stageDocument,
  storageFull,
  unidentified,
  unseal,
  type Dependencies,
  type Stage,
  type TenantTransaction,
} from "@km/foundation";
import { scanPackage } from "./package.js";
import { ExtractError } from "../ingestion/read.js";
import { advanceReading, extensionOf } from "../ingestion/readings.js";
import { drive } from "./drive.js";
import { gcs } from "./gcs.js";
import { github } from "./github.js";
import { SourceProblem, type Connected, type Provider } from "./provider.js";

const minute = 60000;
const interval = 15 * minute;
const maxAttempts = 5;
// How long one file is read before the next one has its turn.
const turn = 20000;
const loops = 3;
// Renewed while the work goes on, so a file does not wait long after a crash.
const lease = sql`interval '90 seconds'`;

// Another version took the place of the file being prepared.
class Superseded extends Error {}
// The service is closing. The file continues when it returns.
class Interrupted extends Error {}
type Tracker = {
  gone: boolean;
  name(attachment: string): void;
  at(stage: Stage): void;
  close(stage: Stage): Promise<void>;
  stop(): Promise<void>;
};

// The key may be only a code. The title always ends with the file name.
const filenameOf = (work: Work) =>
  (work.provider === "drive" ? work.title : work.remote_key)
    .split("/")
    .at(-1)!
    .slice(-180);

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

export const running = sql`s.direct and s.revoked_at is null and ${releasedSource("s")}
    -- A connection pauses when the person who made it leaves, or when its space
    -- starts to require the approval of someone else.
    and (s.provider='upload' or (
      exists(select from km.memberships m where (m.tenant_id,m.id)=(s.tenant_id,s.created_by)
        and m.state='active' and (m.guest_until is null or m.guest_until>now()))
      and not exists(select from km.editor_space_policy e
        where (e.tenant_id,e.space_id)=(s.tenant_id,s.space_id) and e.approval_required)))
    and exists(select from km.organizations t where t.tenant_id=s.tenant_id and t.state='active'
      and t.billing_stage<>'read_only')
    and exists(select from km.wiki_spaces w where (w.tenant_id,w.id)=(s.tenant_id,s.space_id)
      and w.deleted_batch is null)`;

// What a person sent is checked again when it is published: the space may have
// started to require approval, or the person may have left meanwhile.
export const publishable = sql`${running} and (s.provider<>'upload' or (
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
  stopping = false;

  constructor(
    private readonly dependencies: Dependencies,
    private readonly connected = providers,
  ) {}

  private claimDocument(tenant: string) {
    return this.dependencies.inTenant(
      tenant,
      async (tx) =>
        (
          await sql<Work>`update km.ingest_objects o set next_at=now()+${lease},attempts=o.attempts+1
            from km.ingest_sources s where (s.tenant_id,s.id)=(o.tenant_id,o.source_id)
            and (o.tenant_id,o.source_id,o.remote_key)=(
              select w.tenant_id,w.source_id,w.remote_key from km.ingest_objects w
              join km.ingest_sources s on (s.tenant_id,s.id)=(w.tenant_id,w.source_id)
              where w.tenant_id=${tenant} and w.state='direct' and w.status='processing' and w.next_at<=now()
                and s.access_state='ok' and ${running}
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
                and ${running} order by s.next_sync_at,s.id limit 1 for update skip locked)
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
      // Late payment stops the checking too, and what was withdrawn at the
      // origin may not go on answering.
      const stopped =
        rows.length > 0 &&
        (
          await sql`select from km.organizations where tenant_id=${tenant}
            and billing_stage in ('read_only','suspended')`.execute(tx)
        ).rows.length > 0;
      for (const source of rows) {
        const owner =
          await sql`select from km.memberships where tenant_id=${tenant} and id=${source.created_by}
            and state='active' and (guest_until is null or guest_until>now())`.execute(
            tx,
          );
        if (
          owner.rows.length &&
          !stopped &&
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

  // Work that may take long keeps its claim, tells how far it is and notices
  // when the file was replaced or erased meanwhile.
  private track(tenant: string, work: Work) {
    const file = {
      source: work.id,
      key: work.remote_key,
      attachment: work.pending_attachment ?? "",
    };
    let stage: Stage | null = null;
    let running: Promise<void> | undefined;
    let changed = false;
    let renewed = Date.now();
    const tracker = {
      gone: false,
      name(attachment: string) {
        file.attachment = attachment;
      },
      at(next: Stage) {
        stage = next;
        changed = true;
      },
      // Records the end of a stage at once.
      close: async (last: Stage) => {
        stage = null;
        changed = false;
        await running;
        await this.dependencies.inTenant(tenant, (tx) =>
          recordStage(tx, tenant, file, { ...last, finished: true }),
        );
      },
      stop: async () => {
        clearInterval(timer);
        await running;
      },
    };
    const beat = async () => {
      const current = changed ? stage : null;
      changed = false;
      if (!current && Date.now() - renewed < 30000) return;
      renewed = Date.now();
      const held = await this.dependencies.inTenant(tenant, async (tx) => {
        const { rows } =
          await sql`update km.ingest_objects set next_at=now()+${lease}
            where tenant_id=${tenant} and source_id=${work.id} and remote_key=${work.remote_key} and status='processing'
              and (pending_attachment=${file.attachment} or (pending_attachment is null and pending_version=${work.pending_version}))
            returning 1`.execute(tx);
        if (rows.length && current)
          await recordStage(tx, tenant, file, current);
        return rows.length > 0;
      });
      if (!held) tracker.gone = true;
    };
    const timer = setInterval(() => {
      running ??= beat()
        // The next beat tries again.
        .catch(() => {})
        .finally(() => {
          running = undefined;
        });
    }, 2000);
    return tracker;
  }

  // Brings the file from a connected origin. Returns false when it is no longer
  // the wanted version.
  private async receive(tenant: string, work: Work, tracker: Tracker) {
    const provider = this.connected[work.provider];
    if (!provider) throw new Error("Unknown provider");
    const key = work.remote_key;
    const content = await provider.read(await opened(tenant, work), {
      key,
      version: work.pending_version,
      url: work.url,
    });
    const stored = randomUUID();
    tracker.name(stored);
    const room = async (size: number, whole: boolean) => {
      if (
        await this.dependencies.inTenant(tenant, (tx) =>
          storageFull(tx, tenant, size, whole),
        )
      )
        throw new SourceProblem("storage_full");
    };
    let checked = 0;
    const { size, sha256 } = await putStream(
      tenant,
      stored,
      content,
      async (received) => {
        tracker.at({
          name: "receive",
          done: received,
          total: null,
          unit: "bytes",
        });
        if (tracker.gone) throw new Superseded();
        if (received - checked < 64 * 1024 * 1024) return;
        checked = received;
        await room(received, true);
      },
    );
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
                and ${running} for update of o,s`.execute(tx);
        if (!current.rows.length) return null;
        if (await storageFull(tx, tenant, size, true))
          throw new SourceProblem("storage_full");
        const { stale: old } = await stageDocument(tx, tenant, work, {
          key,
          title: work.title,
          filename: filenameOf(work),
          contentType: sourceFileType(key) ?? "application/octet-stream",
          version: work.pending_version,
          url: work.url,
          attachment: stored,
          size,
          sha256,
        });
        // The claim continues with the same number of attempts.
        await sql`update km.ingest_objects set attempts=${work.attempts},next_at=now()+${lease}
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
      return false;
    }
    for (const file of stale) await removeObject(tenant, file);
    work.pending_attachment = stored;
    await tracker.close({
      name: "receive",
      done: size,
      total: size,
      unit: "bytes",
    });
    return true;
  }

  private async document(tenant: string, work: Work) {
    // A file that stops the process every time is given up.
    if (work.attempts > maxAttempts) throw new Error("Too many attempts");
    if (work.provider !== "upload") await this.requireOwner(tenant, work);
    const tracker = this.track(tenant, work);
    try {
      if (!work.pending_attachment) {
        if (!(await this.receive(tenant, work, tracker))) return;
      }
      await this.prepare(tenant, work, work.pending_attachment!, tracker);
    } catch (error) {
      if (tracker.gone || error instanceof Superseded) return;
      if (error instanceof Interrupted)
        return void (await this.pause(tenant, work, work.pending_attachment!));
      throw error;
    } finally {
      await tracker.stop();
    }
  }

  // Checks, identifies, reads and publishes a stored file. Each finished stage
  // is kept, so a restart continues from it.
  private async prepare(
    tenant: string,
    work: Work,
    attachment: string,
    tracker: Tracker,
  ) {
    const key = work.remote_key;
    const filename = filenameOf(work);
    const file = await this.dependencies.inTenant(
      tenant,
      async (tx) =>
        (
          await sql<{
            page_id: string;
            sha256: string;
            size: string;
            checked: boolean;
          }>`select a.page_id,a.sha256,a.object_size size,
              exists(select from km.ingest_progress p where (p.tenant_id,p.attachment_id)=(a.tenant_id,a.id)
                and p.stage='check' and p.finished_at is not null) checked
            from km.wiki_attachments a where a.tenant_id=${tenant} and a.id=${attachment}`.execute(
            tx,
          )
        ).rows[0],
    );
    if (!file) return;
    const size = Number(file.size);
    if (!file.checked) {
      const check = (done: number): Stage => ({
        name: "check",
        done,
        total: size,
        unit: "bytes",
      });
      tracker.at(check(0));
      const path = objectPath(tenant, attachment);
      const whole = await scanFile(path, size, (done) =>
        tracker.at(check(done)),
      );
      const { sha256 } = whole;
      const packaged = ["docx", "xlsx", "pptx"].includes(extensionOf(filename));
      const result =
        whole.result === "clean" && packaged && size > scanWindow
          ? await scanPackage(path, size, () => {
              tracker.at(check(size));
              return !tracker.gone && !this.stopping;
            })
          : whole.result;
      if (tracker.gone) return;
      if (result === "pending")
        return this.postpone(tenant, work, "scanner_wait", 30000);
      if (result !== "clean")
        return this.reject(
          tenant,
          work,
          attachment,
          "blocked",
          result === "rejected" ? "infected" : "unverified",
        );
      if (file.sha256 === unidentified) {
        const outcome = await this.dependencies.inTenant(tenant, (tx) =>
          identifyDocument(tx, tenant, work, key, attachment, sha256),
        );
        if (outcome === "gone") return;
        if (outcome === "unchanged")
          return void (await removeObject(tenant, attachment));
        work.pending_version = sha256;
      } else if (file.sha256 !== sha256)
        throw new Error("Stored file integrity mismatch");
      const problem = sourceFileProblem(
        filename,
        await readPart(tenant, attachment, 0, 65536),
      );
      if (problem)
        return this.reject(tenant, work, attachment, "error", problem);
      await tracker.close(check(size));
    }
    const unit = extensionOf(filename) === "pdf" ? "pages" : "bytes";
    let last = { done: 0, total: size };
    let reading;
    try {
      reading = await advanceReading(
        (run) => this.dependencies.inTenant(tenant, run),
        tenant,
        { page: file.page_id, attachment, filename },
        (done, total) => {
          if (tracker.gone) throw new Superseded();
          if (this.stopping) throw new Interrupted();
          last = { done, total };
          tracker.at({ name: "read", ...last, unit });
        },
        Date.now() + turn,
      );
    } catch (error) {
      if (!(error instanceof ExtractError)) throw error;
      return this.reject(tenant, work, attachment, "error", error.code);
    }
    // Others have their turn before the next pages.
    if (!reading.finished) return this.pause(tenant, work, attachment);
    if (!reading.characters)
      return this.reject(tenant, work, attachment, "error", "no_text");
    if (last.done) await tracker.close({ name: "read", ...last, unit });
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
        reading.unread,
        publishable,
      );
    });
    if (!published && work.provider === "upload")
      await this.reject(tenant, work, attachment, "error", "not_allowed");
  }

  private pause(tenant: string, work: Work, attachment: string) {
    return this.dependencies.inTenant(tenant, async (tx) => {
      await sql`update km.ingest_objects set attempts=0,next_at=clock_timestamp()
        where tenant_id=${tenant} and source_id=${work.id} and remote_key=${work.remote_key}
          and pending_attachment=${attachment}`.execute(tx);
    });
  }

  // A request locks the person first and the wiki later. The same order here
  // keeps the two from waiting for each other.
  private holdSender(tx: TenantTransaction, tenant: string, work: Work) {
    return sql`select from km.memberships where tenant_id=${tenant} and id=(select sent_by from km.ingest_objects
      where tenant_id=${tenant} and source_id=${work.id} and remote_key=${work.remote_key}) for key share`.execute(
      tx,
    );
  }

  // Who sent a file may have left the page long ago.
  private async tellSender(
    tx: TenantTransaction,
    tenant: string,
    work: Work,
    attachment: string,
  ) {
    await sql`select km.record_channel_notice(o.tenant_id,o.sent_by,${"file-failed:" + attachment},'sync',false,o.page_id)
      from km.ingest_objects o where o.tenant_id=${tenant} and o.source_id=${work.id}
        and o.remote_key=${work.remote_key} and o.sent_by is not null`.execute(
      tx,
    );
  }

  private async reject(
    tenant: string,
    work: Work,
    attachment: string,
    status: "error" | "blocked",
    code: string,
  ) {
    const removed = await this.dependencies.inTenant(tenant, async (tx) => {
      await this.holdSender(tx, tenant, work);
      const rejected = await rejectDocument(
        tx,
        tenant,
        work.id,
        work.remote_key,
        attachment,
        status,
        code,
      );
      if (rejected) await this.tellSender(tx, tenant, work, attachment);
      return rejected;
    });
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
      await this.holdSender(tx, tenant, work);
      await sql`update km.ingest_objects set status=${last ? "error" : "processing"},
          error=${last ? (problem?.code ?? "failed") : null},changed_at=now(),
          next_at=now()+${Math.min(600, 5 * 3 ** work.attempts)}::int*interval '1 second'
        where tenant_id=${tenant} and source_id=${work.id} and remote_key=${work.remote_key}
          and pending_version=${work.pending_version}
          and pending_attachment is not distinct from ${work.pending_attachment}::uuid`.execute(
        tx,
      );
      if (last && work.pending_attachment)
        await this.tellSender(tx, tenant, work, work.pending_attachment);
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
          returning (${problem.denied} and ${source.access_state}::text<>'denied') hidden`.execute(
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
        // The beginning is enough to prove it.
        const content = await provider.read(source, sample);
        const parts =
          Symbol.asyncIterator in content
            ? content[Symbol.asyncIterator]()
            : content[Symbol.iterator]();
        await parts.next();
        await parts.return?.();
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
        and s.credential_version=${source.credential_version} and ${running} for update`.execute(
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
                }>`select o.source_id,o.remote_key,s.access_state<>'denied' readable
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

// A file whose sending was abandoned does not keep its space for ever.
export async function removeAbandoned(
  dependencies: Dependencies,
  tenant: string,
) {
  const removed = await dependencies.inTenant(tenant, async (tx) => {
    const { rows } = await sql<{
      id: string;
    }>`delete from km.knowledge_uploads u
      where u.tenant_id=${tenant} and not exists(select from km.organizations t
        where t.tenant_id=u.tenant_id and t.billing_stage in ('read_only','suspended'))
        and (u.updated_at<now()-interval '24 hours'
        or exists(select from km.wiki_spaces w where (w.tenant_id,w.id)=(u.tenant_id,u.space_id)
          and w.deleted_batch is not null)) returning id`.execute(tx);
    return rows;
  });
  for (const { id } of removed) await removeObject(tenant, id);
}

export function runSources(dependencies: Dependencies) {
  const worker = new SourceWorker(dependencies);
  // More than one, so that a very large file does not hold the small ones.
  const active = new Array<Promise<void> | undefined>(loops);
  let stopped = false;
  let cleaned = 0;
  const run = async (loop: number) => {
    const tenants = (
      await sql<{
        tenant_id: string;
      }>`select tenant_id from km.ingest_tenants order by tenant_id`.execute(
        dependencies.database,
      )
    ).rows;
    if (loop === 0 && Date.now() - cleaned > 60000) {
      cleaned = Date.now();
      for (const { tenant_id } of tenants)
        await removeAbandoned(dependencies, tenant_id);
    }
    for (const { tenant_id } of tenants)
      // A few steps each, so a large source does not hold the others back.
      for (let step = 0; step < 5 && !stopped; step++)
        if (!(await worker.step(tenant_id))) break;
  };
  const timer = setInterval(() => {
    for (let loop = 0; loop < loops; loop++)
      active[loop] ??= run(loop)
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
          active[loop] = undefined;
        });
  }, 1000);
  return async () => {
    stopped = true;
    worker.stopping = true;
    clearInterval(timer);
    await Promise.all(active);
  };
}
