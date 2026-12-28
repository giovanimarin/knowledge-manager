import { randomUUID } from "node:crypto";
import {
  connectedProviders,
  directProviders,
  fileDigest,
  googleKey,
  maxSourceFile,
  purgeDocuments,
  putObject,
  readObject,
  removeObject,
  seal,
  sourceCredential,
  sourceFileProblem,
  sourceFileType,
  sql,
  stageDocument,
  type SourceOwner,
} from "@km/foundation";
import { EditorStore } from "../editor/store.js";
import {
  localMember,
  mayEraseDocuments,
  requireStepUp,
} from "../identity/policy.js";
import { id, IdentityError, string } from "../identity/security.js";
import { audit } from "../identity/sessions.js";

const missing = () => new IdentityError(404);
const invalid = () => new IdentityError(400);

type Row = SourceOwner & {
  title: string;
  space_title: string;
  provider: string;
  target: string | null;
  branch: string | null;
  folder: string | null;
  has_credential: boolean;
  access_state: string;
  sync_error: string | null;
  synced_at: Date | null;
  next_sync_at: Date | null;
  skipped: number;
  files: number;
  ready: number;
  processing: number;
  failed: number;
  retryable: number;
  paused: string | null;
};

// A published file is available once its text is in the search index.
const documentState = sql`case
  when o.status<>'ready' then o.status
  when exists(select from km.ingest_eligible g where (g.tenant_id,g.page_id)=(o.tenant_id,o.page_id)) then 'ready'
  when exists(select from km.ingest_jobs j join km.editor_publications p
    on (p.tenant_id,p.page_id,p.id)=(j.tenant_id,j.page_id,j.publication_id) and p.withdrawn_at is null
    where (j.tenant_id,j.page_id)=(o.tenant_id,o.page_id) and j.status='failed') then 'error'
  else 'processing' end`;

// Other problems need a new file, not a new attempt.
const retryable = ["failed", "storage_full", "unavailable"];

const repository =
  /^(?:https:\/\/github\.com\/)?([A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}?)(?:\.git)?\/?$/;

const driveFolder =
  /^(?:https:\/\/drive\.google\.com\/(?:drive\/(?:u\/\d+\/)?folders\/|open\?id=))?([A-Za-z0-9_-]{10,100})(?:[?&][^\s]*)?$/;

function folderInput(value: unknown) {
  if (value === undefined || value === null || value === "") return null;
  const folder = string(value, 300).replace(/^\/+|\/+$/g, "");
  if (
    !folder ||
    folder.split("/").some((part) => !part || part === "." || part === "..")
  )
    throw invalid();
  return folder;
}

function connectionInput(provider: string, body: Record<string, unknown>) {
  const folder = folderInput(body.folder);
  const credential =
    body.credential === undefined || body.credential === ""
      ? null
      : string(body.credential, 8192).trim();
  if (provider === "github") {
    const target = repository.exec(string(body.target, 200).trim())?.[1];
    if (!target || target.endsWith("/.") || target.endsWith("/.."))
      throw invalid();
    const branch =
      body.branch === undefined || body.branch === ""
        ? null
        : string(body.branch, 200);
    if (branch && !/^[^\s~^:?*[\\]+$/.test(branch)) throw invalid();
    if (credential && !/^[A-Za-z0-9_]{20,255}$/.test(credential))
      throw invalid();
    return { target, branch, folder, credential };
  }
  if (credential && !googleKey(credential)) throw invalid();
  if (provider === "drive") {
    // A shared folder still needs a key: the Drive only answers to someone.
    const target = driveFolder.exec(string(body.target, 300).trim())?.[1];
    if (!target || !credential || folder) throw invalid();
    return { target, branch: null, folder: null, credential };
  }
  const target = string(body.target, 230)
    .trim()
    .replace(/^gs:\/\//, "")
    .replace(/\/+$/, "");
  if (!/^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/.test(target)) throw invalid();
  return { target, branch: null, folder, credential };
}

export class Sources {
  private readonly removals = new Set<string>();
  private readonly created = new Set<string>();

  constructor(private readonly store: EditorStore) {}

  private get tx() {
    return this.store.tx;
  }
  private get tenant() {
    return this.store.tenant;
  }

  // Files leave the disk only after the database confirms.
  async finish(committed: boolean) {
    for (const key of committed ? this.removals : this.created)
      await removeObject(this.tenant, key).catch(() =>
        console.error(
          JSON.stringify({ service: "api", event: "source_cleanup_failed" }),
        ),
      );
  }

  // A file becomes knowledge without a draft, so who sends it must be able to
  // publish. A space that requires approval only accepts Wiki documents, because
  // there another person has to review each version.
  private async mayUpload(space: string) {
    if (this.store.actor.kind !== "member") return false;
    const approval = (
      await sql<{ approval_required: boolean }>`select approval_required
        from km.editor_space_policy where space_id=${space}`.execute(this.tx)
    ).rows[0]?.approval_required;
    return !approval && this.mayPublish(space);
  }

  private async mayPublish(resource: string) {
    for (const action of [
      "content.read",
      "content.edit",
      "content.publish",
    ] as const)
      if (!(await this.store.can(action, resource))) return false;
    return true;
  }

  // Someone may be able to stop a source in a space that no longer accepts one.
  private async mayManage({ provider, space_id }: Row) {
    if (this.store.actor.kind !== "member") return false;
    return (
      (await this.mayPublish(space_id)) &&
      (provider === "upload" || (await this.mayGovern(space_id)))
    );
  }

  private async mayGovern(space: string) {
    return (
      (await this.store.can("knowledge.govern", space)) &&
      (await this.store.can("content.acl.manage", space))
    );
  }

  // Documents inherit the rules of their space. Only those with rules of their
  // own need a separate check.
  private async hidden(source: string | null) {
    const { rows } = await sql<{ page_id: string }>`select o.page_id
      from km.ingest_objects o join km.ingest_sources s on (s.tenant_id,s.id)=(o.tenant_id,o.source_id)
      where s.direct and s.revoked_at is null and s.access_state='ok' and o.page_id is not null
        and (${source}::uuid is null or s.id=${source})
        and (exists(select from km.identity_grants g where (g.tenant_id,g.resource_id)=(o.tenant_id,o.page_id))
          or exists(select from km.ingest_origin_denials d where (d.tenant_id,d.page_id)=(o.tenant_id,o.page_id)))`.execute(
      this.tx,
    );
    const hidden = [];
    for (const { page_id } of rows)
      if (!(await this.store.can("content.read", page_id)))
        hidden.push(page_id);
    return hidden;
  }

  private async mayConnect(space: string) {
    return (await this.mayUpload(space)) && this.mayGovern(space);
  }

  private stepUp() {
    requireStepUp(localMember(this.store.actor));
  }

  private async liveSpace(space: string) {
    if (!(await this.store.can("content.read", space))) throw missing();
    const live =
      await sql`select from km.wiki_spaces where id=${space} and deleted_batch is null`.execute(
        this.tx,
      );
    if (!live.rows.length) throw missing();
  }

  private async rows(source: string | null) {
    const hidden = await this.hidden(source);
    return (
      await sql<Row>`select s.id,s.space_id,s.created_by,s.title,w.title space_title,s.provider,s.target,s.branch,
          s.folder,s.credential is not null has_credential,s.access_state,s.sync_error,s.synced_at,s.next_sync_at,s.skipped,
          case when s.provider='upload' then null
            when not exists(select from km.memberships m where (m.tenant_id,m.id)=(s.tenant_id,s.created_by)
              and m.state='active' and (m.guest_until is null or m.guest_until>now())) then 'owner_left'
            when exists(select from km.editor_space_policy e
              where (e.tenant_id,e.space_id)=(s.tenant_id,s.space_id) and e.approval_required)
            then 'approval_required' end paused,
          count(d.state)::int files,
          count(*) filter(where d.state='ready')::int ready,
          count(*) filter(where d.state='processing')::int processing,
          count(*) filter(where d.state in ('error','blocked'))::int failed,
          count(*) filter(where d.state='error' and (d.status='ready' or d.error=any(${retryable}::text[])))::int retryable
        from km.ingest_sources s
        join km.wiki_spaces w on (w.tenant_id,w.id)=(s.tenant_id,s.space_id) and w.deleted_batch is null
        left join lateral (select ${documentState} state,o.status,o.error from km.ingest_objects o
          where (o.tenant_id,o.source_id)=(s.tenant_id,s.id)
            and (o.page_id is null or not o.page_id=any(${hidden}::uuid[]))) d on true
        where s.direct and s.revoked_at is null and (${source}::uuid is null or s.id=${source})
        group by s.tenant_id,s.id,w.title order by lower(s.title),s.id limit 200`.execute(
        this.tx,
      )
    ).rows;
  }

  private async view(row: Row) {
    const released = directProviders(this.tenant).includes(row.provider);
    const manage = await this.mayManage(row);
    const problem = row.paused ?? row.sync_error;
    const state = !released
      ? "disabled"
      : row.access_state !== "ok"
        ? "denied"
        : row.provider !== "upload" && !row.synced_at && !problem
          ? "processing"
          : problem && !row.files
            ? "error"
            : row.processing
              ? "processing"
              : row.failed || problem
                ? "attention"
                : "ready";
    return {
      id: row.id,
      provider: row.provider,
      title: row.title,
      space: { id: row.space_id, title: row.space_title },
      target: row.target,
      branch: row.branch,
      folder: row.folder,
      hasCredential: row.has_credential,
      state,
      problem,
      syncedAt: row.synced_at,
      nextSyncAt: row.next_sync_at,
      skipped: row.skipped,
      files: row.files,
      ready: row.ready,
      processing: row.processing,
      failed: row.failed,
      retryable: row.retryable,
      manage,
    };
  }

  private async source(value: string | undefined) {
    const row = (await this.rows(id(value)))[0];
    if (!row || !(await this.store.can("content.read", row.space_id)))
      throw missing();
    return row;
  }

  private async managed(value: string | undefined) {
    const row = await this.source(value);
    if (!(await this.mayManage(row))) throw missing();
    return row;
  }

  private record(action: string, resource: string) {
    return audit(
      this.tx,
      this.tenant,
      this.store.member,
      "sources." + action,
      "success",
      resource,
    );
  }

  async dispatch(
    method: string,
    path: string,
    body: unknown,
    query: URLSearchParams,
  ) {
    if (path === "/v1/sources" && method === "GET") return this.list();
    if (path === "/v1/sources" && method === "POST")
      return this.connect((body ?? {}) as Record<string, unknown>);
    if (path === "/v1/sources/files" && method === "POST")
      return this.upload(body, query);
    const document = /^\/v1\/sources\/documents\/([^/]+)\/file$/.exec(path);
    if (document && method === "GET")
      return this.download(
        id(document[1]),
        query.has("version") ? id(query.get("version")) : null,
      );
    const match =
      /^\/v1\/sources\/([^/]+)(?:\/(documents|sync|credential|retries))?$/.exec(
        path,
      );
    if (!match) throw missing();
    const [, key, section] = match;
    if (method === "GET" && section === "documents") return this.documents(key);
    if (method === "DELETE" && section === "documents")
      return this.removeDocument(key, query);
    if (method === "POST" && section === "retries") return this.retry(key);
    if (method === "POST" && section === "sync") return this.sync(key);
    if (method === "PUT" && section === "credential")
      return this.credential(key, (body ?? {}) as Record<string, unknown>);
    if (method === "DELETE" && !section) return this.remove(key);
    throw missing();
  }

  private async list() {
    const spaces = [];
    const { rows } = await sql<{
      id: string;
      title: string;
      approval: boolean;
    }>`select id,title,exists(select from km.editor_space_policy e
        where e.space_id=km.wiki_spaces.id and e.approval_required) approval
      from km.wiki_spaces where deleted_batch is null order by lower(title),id`.execute(
      this.tx,
    );
    for (const space of rows) {
      if (!(await this.store.can("content.read", space.id))) continue;
      spaces.push({
        ...space,
        upload: await this.mayUpload(space.id),
        connect: await this.mayConnect(space.id),
      });
    }
    const readable = new Set(spaces.map(({ id }) => id));
    const sources = [];
    for (const row of await this.rows(null))
      if (readable.has(row.space_id)) sources.push(await this.view(row));
    const released = directProviders(this.tenant);
    return {
      spaces,
      sources,
      providers: connectedProviders.filter((name) => released.includes(name)),
    };
  }

  private async documents(key: string | undefined) {
    const source = await this.source(key);
    const before = await this.view(source);
    // Nothing of an origin that stopped allowing access is shown, not even names.
    const closed = ({ state }: { state: string }) =>
      state === "denied" || state === "disabled";
    if (closed(before)) return { source: before, documents: [] };
    const hidden = new Set(await this.hidden(source.id));
    const { rows } = await sql<{
      key: string;
      page_id: string | null;
      title: string;
      state: string;
      error: string | null;
      url: string | null;
      earlier: boolean;
      unread_pages: number;
      changed_at: Date;
    }>`select * from (select o.remote_key key,o.page_id,coalesce(o.title,o.remote_key) title,
        ${documentState} state,o.error,o.url,o.version<>'' and o.status<>'ready' earlier,o.unread_pages,o.changed_at
      from km.ingest_objects o where o.source_id=${source.id}) d
      order by case d.state when 'blocked' then 0 when 'error' then 0 when 'processing' then 1 else 2 end,
        lower(d.title),d.key limit 501`.execute(this.tx);
    const documents = [];
    for (const { page_id, unread_pages, changed_at, ...row } of rows) {
      if (page_id && hidden.has(page_id)) continue;
      documents.push({
        ...row,
        id: page_id,
        unreadPages: unread_pages,
        changedAt: changed_at,
      });
    }
    // A file may become ready during the reading, so the summary comes last and
    // never says that a file already listed as ready is still being processed.
    const view = await this.view(await this.source(key));
    return { source: view, documents: closed(view) ? [] : documents };
  }

  private async upload(body: unknown, query: URLSearchParams) {
    const space = id(query.get("space"));
    await this.liveSpace(space);
    if (!(await this.mayUpload(space))) throw missing();
    const name = string(query.get("name"), 180);
    if (
      !Buffer.isBuffer(body) ||
      /[\\/]/.test(name) ||
      [...name].some((char) => char.charCodeAt(0) < 32)
    )
      throw invalid();
    const type = sourceFileType(name);
    if (!type || sourceFileProblem(name, body)) throw invalid();
    if (body.length > maxSourceFile) throw invalid();
    await this.store.lock();
    const used = (
      await sql<{ full: boolean }>`select
        coalesce((select sum(coalesce(object_size,octet_length(bytes))) from km.wiki_attachments),0)
          +${body.length} > coalesce((select storage_bytes from km.tenant_entitlements),52428800)
        or coalesce((select expires_at<=clock_timestamp() from km.tenant_entitlements),false) as full`.execute(
        this.tx,
      )
    ).rows[0];
    if (used?.full) throw new IdentityError(429);
    const found = (
      await sql<SourceOwner>`select id,space_id,created_by from km.ingest_sources
        where space_id=${space} and direct and provider='upload' and revoked_at is null`.execute(
        this.tx,
      )
    ).rows[0];
    if (found) {
      await this.mayReplace(found.id, name);
      const same =
        await sql`select from km.ingest_objects where source_id=${found.id}
        and remote_key=${name} and version=${fileDigest(body)} and status='ready'`.execute(
          this.tx,
        );
      if (same.rows.length) return { source: found.id, name, unchanged: true };
    }
    const source = found ?? {
      id: randomUUID(),
      space_id: space,
      created_by: this.store.member!,
    };
    if (!found)
      await sql`insert into km.ingest_sources(tenant_id,id,space_id,title,provider,direct,created_by)
        values(${this.tenant},${source.id},${space},'Arquivos enviados','upload',true,${source.created_by})`.execute(
        this.tx,
      );
    const attachment = randomUUID();
    const sha256 = fileDigest(body);
    this.created.add(attachment);
    await putObject(this.tenant, attachment, body);
    const staged = await stageDocument(this.tx, this.tenant, source, {
      key: name,
      title: name,
      filename: name,
      contentType: type,
      version: sha256,
      url: null,
      attachment,
      size: body.length,
      sha256,
      sentBy: this.store.member!,
    });
    for (const stale of staged.stale) this.removals.add(stale);
    await this.record("file.send", staged.page);
    return { source: source.id, name };
  }

  // A document may be more restricted than its space. Returns its identifier,
  // or undefined when there is no file with this name.
  private async mayReplace(source: string, name: string) {
    const row = (
      await sql<{
        page_id: string | null;
      }>`select page_id from km.ingest_objects
        where source_id=${source} and remote_key=${name}`.execute(this.tx)
    ).rows[0];
    if (row?.page_id && !(await this.mayPublish(row.page_id))) throw missing();
    return row?.page_id;
  }

  private async connect(body: Record<string, unknown>) {
    const provider = string(body.provider, 30);
    if (
      !connectedProviders.some((name) => name === provider) ||
      !directProviders(this.tenant).includes(provider)
    )
      throw missing();
    const space = id(body.spaceId);
    await this.liveSpace(space);
    if (!(await this.mayConnect(space))) throw missing();
    this.stepUp();
    const { target, branch, folder, credential } = connectionInput(
      provider,
      body,
    );
    await this.store.lock();
    const repeated =
      await sql`select from km.ingest_sources where direct and revoked_at is null and space_id=${space}
        and provider=${provider} and lower(target)=lower(${target}) and branch is not distinct from ${branch}
        and folder is not distinct from ${folder}`.execute(this.tx);
    if (repeated.rows.length) throw new IdentityError(409);
    const key = randomUUID();
    const sealed =
      credential &&
      (await seal(credential, sourceCredential(this.tenant, key)));
    await sql`insert into km.ingest_sources(tenant_id,id,space_id,title,provider,direct,created_by,target,branch,folder,credential,next_sync_at)
      values(${this.tenant},${key},${space},${provider === "drive" ? "Pasta do Google Drive" : target + (folder ? "/" + folder : "")},${provider},true,
        ${this.store.member},${target},${branch},${folder},${sealed},now())`.execute(
      this.tx,
    );
    await this.record("connect", space);
    return { id: key };
  }

  private async credential(
    key: string | undefined,
    body: Record<string, unknown>,
  ) {
    const source = await this.managed(key);
    if (source.provider === "upload") throw missing();
    this.stepUp();
    const { credential } = connectionInput(source.provider, {
      target: source.target,
      credential: body.credential,
    });
    if (!credential) throw invalid();
    const sealed = await seal(
      credential,
      sourceCredential(this.tenant, source.id),
    );
    // The content stays hidden until the new key proves it can read.
    await sql`update km.ingest_sources set created_by=${this.store.member},credential=${sealed},credential_version=credential_version+1,
      sync_attempts=0,next_sync_at=now() where id=${source.id}`.execute(
      this.tx,
    );
    await this.record("credential.replace", source.space_id);
    return { id: source.id };
  }

  private async sync(key: string | undefined) {
    const source = await this.managed(key);
    if (source.provider === "upload") throw missing();
    // Whoever asks for a new reading takes over a connection left behind.
    const abandoned =
      source.paused === "owner_left" || source.sync_error === "owner_access";
    if (abandoned) this.stepUp();
    await sql`update km.ingest_sources s set created_by=${this.store.member} where s.id=${source.id}
      and ${abandoned}`.execute(this.tx);
    await sql`update km.ingest_sources set next_sync_at=now() where id=${source.id}
      and (synced_at is null or synced_at<now()-interval '1 minute' or sync_error is not null)`.execute(
      this.tx,
    );
    await this.record("sync", source.space_id);
    return { id: source.id };
  }

  private async retry(key: string | undefined) {
    const source = await this.managed(key);
    await sql`update km.ingest_objects set status='processing',error=null,attempts=0,next_at=now()
      where source_id=${source.id} and status='error' and error=any(${retryable}::text[])
        and (pending_attachment is not null or ${source.provider !== "upload"})`.execute(
      this.tx,
    );
    await sql`insert into km.ingest_jobs(tenant_id,id,page_id,publication_id,kind)
      select p.tenant_id,gen_random_uuid(),p.page_id,p.id,'reprocess' from km.ingest_objects o
      join km.editor_publications p on (p.tenant_id,p.page_id)=(o.tenant_id,o.page_id) and p.withdrawn_at is null
      where o.source_id=${source.id} and o.status='ready'
        and not exists(select from km.ingest_generations g where (g.tenant_id,g.page_id)=(o.tenant_id,o.page_id))
        and not exists(select from km.ingest_jobs j where (j.tenant_id,j.page_id)=(o.tenant_id,o.page_id)
          and j.status='queued')`.execute(this.tx);
    await this.record("retry", source.space_id);
    return { id: source.id };
  }

  private async removeDocument(
    key: string | undefined,
    query: URLSearchParams,
  ) {
    const source = await this.managed(key);
    // A connected origin decides which files exist.
    if (source.provider !== "upload") throw missing();
    const name = string(query.get("key"), 400);
    const page = await this.mayReplace(source.id, name);
    if (page === undefined) throw missing();
    this.stepUp();
    for (const file of await purgeDocuments(this.tx, this.tenant, source.id, [
      name,
    ]))
      this.removals.add(file);
    await this.record("file.remove", page ?? source.space_id);
    return { removed: true };
  }

  private async remove(key: string | undefined) {
    const source = await this.managed(key);
    if (source.provider === "upload") throw missing();
    const pages = (
      await sql<{ page_id: string }>`select page_id from km.ingest_objects
        where source_id=${source.id} and page_id is not null`.execute(this.tx)
    ).rows.map(({ page_id }) => page_id);
    if (
      !(await mayEraseDocuments(this.tx, this.tenant, this.store.actor, pages))
    )
      throw missing();
    this.stepUp();
    for (const file of await purgeDocuments(
      this.tx,
      this.tenant,
      source.id,
      null,
    ))
      this.removals.add(file);
    await sql`update km.ingest_sources set revoked_at=now(),credential=null,cursor=null,native_cursor=null,
      next_sync_at=null,credential_version=credential_version+1 where id=${source.id}`.execute(
      this.tx,
    );
    await this.record("disconnect", source.space_id);
    return { removed: true };
  }

  private async download(page: string, version: string | null) {
    if (!(await this.store.can("content.read", page))) throw missing();
    const file = (
      await sql<{
        id: string;
        filename: string;
        content_type: string;
        sha256: string;
      }>`select a.id,a.filename,a.content_type,a.sha256 from km.wiki_attachments a
        join km.wiki_pages w on (w.tenant_id,w.id)=(a.tenant_id,a.page_id)
        where w.id=${page} and w.source_id is not null and w.deleted_batch is null and a.scan_state='clean'
          and (case when ${version}::uuid is null then a.superseded_at is null else a.id=${version}::uuid end)`.execute(
        this.tx,
      )
    ).rows[0];
    if (!file) throw missing();
    const bytes = await readObject(this.tenant, file.id);
    if (fileDigest(bytes) !== file.sha256)
      throw new Error("Source file integrity mismatch");
    await this.record("file.open", page);
    return {
      filename: file.filename,
      contentType: file.content_type,
      data: bytes.toString("base64"),
    };
  }
}
