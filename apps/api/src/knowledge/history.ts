import { sql, unhomologatedLineage } from "@km/foundation";
import type { EditorStore } from "../editor/store.js";
import { IdentityError, id, string } from "../identity/security.js";
import { audit } from "../identity/sessions.js";
import { compare, type Part } from "./changes.js";

// Pages the reader may question and read, decided by the caller of this module.
export type Readable = (pages: string[]) => Promise<string[]>;

export type Version = {
  page_id: string;
  id: string;
  revision: number;
  published_at: Date;
  withdrawn_at: Date | null;
};

type Titled = { id: string; title: string };
export type Status =
  | { state: "current" }
  | { state: "replaced"; since: Date; by?: Titled }
  | {
      state: "conflict";
      with: (Titled & { mark: string; since: Date; maySettle?: boolean })[];
    };

const shownVersions = 50;

// Published, not in the trash and with an origin that still answers for it.
async function published(store: EditorStore, pages: string[]) {
  if (!pages.length) return new Map<string, string>();
  const { rows } = await sql<Titled>`select w.id,v.title from km.wiki_pages w
    join km.editor_publications p on (p.tenant_id,p.page_id)=(w.tenant_id,w.id)
      and p.withdrawn_at is null and (p.expires_at is null or p.expires_at>statement_timestamp())
    join km.editor_versions v on (v.tenant_id,v.page_id,v.revision)=(p.tenant_id,p.page_id,p.revision)
    join km.organizations o on o.tenant_id=w.tenant_id and o.state='active'
    where w.tenant_id=${store.tenant} and w.id=any(${pages}::uuid[]) and w.deleted_batch is null
      and not exists(select from km.ingest_origin_denials d where (d.tenant_id,d.page_id)=(w.tenant_id,w.id))
      and not ${unhomologatedLineage(store.tenant, sql`w.id`)}`.execute(
    store.tx,
  );
  return new Map(rows.map(({ id, title }) => [id, title]));
}

export async function openDocuments(
  store: EditorStore,
  readable: Readable,
  pages: string[],
) {
  const allowed = await readable([...new Set(pages)]);
  return published(store, allowed);
}

// Versions that were replaced by the next one, up to the current. A version
// that somebody withdrew, or that expired, ends the history: what was taken
// back does not return through it.
export async function versions(store: EditorStore, pages: string[]) {
  const { rows } = await sql<Version>`with recursive history as (
      select p.*,0 steps from km.editor_publications p
      where p.tenant_id=${store.tenant} and p.page_id=any(${pages}::uuid[]) and p.withdrawn_at is null
        and (p.expires_at is null or p.expires_at>statement_timestamp())
      union all
      select o.*,h.steps+1 from history h join km.editor_publications o
        on o.tenant_id=h.tenant_id and o.page_id=h.page_id and o.withdrawn_at=h.published_at and o.id<>h.id
          and o.published_at<h.published_at
      where h.steps<${shownVersions}
        and (o.expires_at is null or o.expires_at>statement_timestamp())
    ) select page_id,id,revision,published_at,withdrawn_at from history order by page_id,steps`.execute(
    store.tx,
  );
  return rows;
}

// Comparing very long texts would hold the service for everyone else.
const comparable = 2000000;

// Text of the versions. A file that was removed or blocked is left out, and a
// version not recorded yet, or that could not be read, has no entry.
export async function texts(store: EditorStore, publications: string[]) {
  const { rows } = await sql<{ id: string; parts: Part[] }>`
    select k.publication_id id,coalesce((select jsonb_agg(jsonb_build_object('section',t.section,
        'content',t.content,'attachment_id',t.attachment_id) order by t.ordinal)
      from km.knowledge_version_parts t
      where (t.tenant_id,t.page_id,t.publication_id)=(k.tenant_id,k.page_id,k.publication_id)
        and (t.attachment_id is null or exists(select from km.wiki_attachments a
          join km.wiki_pages w on (w.tenant_id,w.id)=(a.tenant_id,a.page_id)
          where (a.tenant_id,a.page_id,a.id)=(t.tenant_id,t.page_id,t.attachment_id) and a.scan_state='clean'
            -- Each version of a source document is a new file. Elsewhere the file
            -- must still belong to the current publication.
            and (w.source_id is not null or exists(select from km.ingest_clean_files f
              join km.editor_publications p on (p.tenant_id,p.page_id,p.id)=(f.tenant_id,f.page_id,f.publication_id)
              where (f.tenant_id,f.page_id,f.id)=(t.tenant_id,t.page_id,t.attachment_id) and p.withdrawn_at is null))))
      ),'[]'::jsonb) parts
    from km.knowledge_versions k
    where k.tenant_id=${store.tenant} and k.publication_id=any(${publications}::uuid[]) and k.readable
      and k.characters<=${comparable}`.execute(store.tx);
  return new Map(rows.map(({ id, parts }) => [id, parts]));
}

// Says what people decided about each page. Another document is only named to
// someone who can read it, and a conflict is not mentioned to anyone else.
export async function statuses(
  store: EditorStore,
  readable: Readable,
  pages: string[],
) {
  const found = new Map<string, Status>();
  if (!pages.length) return found;
  const { rows } = await sql<{
    id: string;
    page_id: string;
    state: "replaced" | "conflict";
    other_id: string | null;
    marked_at: Date;
  }>`select id,page_id,state,other_id,marked_at from km.knowledge_marks m
    where tenant_id=${store.tenant} and (page_id=any(${pages}::uuid[])
      or (state='conflict' and other_id=any(${pages}::uuid[])))
      -- A replaced document no longer disputes with the current one.
      and (state='replaced' or not exists(select from km.knowledge_marks r
        where r.tenant_id=m.tenant_id and r.state='replaced' and r.page_id in (m.page_id,m.other_id)))
    order by marked_at,id`.execute(store.tx);
  const named = rows.length
    ? await openDocuments(
        store,
        readable,
        rows.flatMap(({ page_id, other_id }) =>
          other_id ? [page_id, other_id] : [page_id],
        ),
      )
    : new Map<string, string>();
  for (const page of new Set(pages)) {
    const own = rows.filter(
      (row) =>
        row.page_id === page ||
        (row.state === "conflict" && row.other_id === page),
    );
    const replaced = own.find(({ state }) => state === "replaced");
    if (replaced) {
      const title = replaced.other_id && named.get(replaced.other_id);
      found.set(page, {
        state: "replaced",
        since: replaced.marked_at,
        ...(title ? { by: { id: replaced.other_id!, title } } : {}),
      });
      continue;
    }
    const others = own.flatMap(({ id: mark, page_id, other_id, marked_at }) => {
      const other = page_id === page ? other_id : page_id;
      const title = other && named.get(other);
      return title ? [{ id: other, title, mark, since: marked_at }] : [];
    });
    if (others.length) found.set(page, { state: "conflict", with: others });
  }
  return found;
}

const missing = () => new IdentityError(404);

// The caller already showed the documents to this person, so a refusal here
// only says that the role is not enough. A conflict changes both documents.
async function requirePublisher(store: EditorStore, pages: string[]) {
  if (!store.member) throw missing();
  for (const page of pages)
    if (!(await store.can("content.publish", page)))
      throw new IdentityError(403);
}

async function mark(
  store: EditorStore,
  readable: Readable,
  page: string,
  body: Record<string, unknown>,
) {
  const other = id(body.otherId);
  const { state } = body;
  if ((state !== "replaced" && state !== "conflict") || other === page)
    throw new IdentityError(400);
  await store.lock();
  if ((await openDocuments(store, readable, [page, other])).size !== 2)
    throw missing();
  await requirePublisher(store, state === "conflict" ? [page, other] : [page]);
  const current = await statuses(store, readable, [page, other]);
  // The replacement has to be current, which also prevents a circle.
  if (
    current.get(other)?.state === "replaced" ||
    current.get(page)?.state === "replaced"
  )
    throw new IdentityError(409, "already_replaced");
  await sql`insert into km.knowledge_marks(tenant_id,page_id,state,other_id,marked_by)
    values(${store.tenant},${page},${state},${other},${store.member}) on conflict do nothing`.execute(
    store.tx,
  );
  await audit(
    store.tx,
    store.tenant,
    store.member,
    "knowledge.document." + state,
    "success",
    page,
  );
}

// Returns a replaced document to the answers.
async function restore(store: EditorStore, page: string) {
  await store.lock();
  await requirePublisher(store, [page]);
  const removed =
    await sql`delete from km.knowledge_marks where tenant_id=${store.tenant} and page_id=${page}
      and state='replaced' returning 1`.execute(store.tx);
  if (!removed.rows.length) throw missing();
  await audit(
    store.tx,
    store.tenant,
    store.member,
    "knowledge.document.current",
    "success",
    page,
  );
}

async function settle(
  store: EditorStore,
  readable: Readable,
  page: string,
  key: string,
) {
  await store.lock();
  const status = (await statuses(store, readable, [page])).get(page);
  const other =
    status?.state === "conflict" &&
    status.with.find(({ mark }) => mark === key);
  if (!other) throw missing();
  await requirePublisher(store, [page, other.id]);
  await sql`delete from km.knowledge_marks where tenant_id=${store.tenant} and id=${key}`.execute(
    store.tx,
  );
  await audit(
    store.tx,
    store.tenant,
    store.member,
    "knowledge.document.settled",
    "success",
    page,
  );
}

async function detail(store: EditorStore, readable: Readable, page: string) {
  const title = (await openDocuments(store, readable, [page])).get(page);
  if (title === undefined) throw missing();
  const mayMark = !!store.member && (await store.can("content.publish", page));
  const status = (await statuses(store, readable, [page])).get(page) ?? {
    state: "current" as const,
  };
  if (status.state === "conflict" && mayMark)
    for (const other of status.with)
      other.maySettle = await store.can("content.publish", other.id);
  return {
    id: page,
    title,
    status,
    mayMark,
    versions: (await versions(store, [page])).map((version) => ({
      id: version.id,
      revision: version.revision,
      publishedAt: version.published_at,
      until: version.withdrawn_at,
    })),
  };
}

const shownChanges = 200;

async function changes(
  store: EditorStore,
  readable: Readable,
  page: string,
  query: URLSearchParams,
) {
  if (!(await openDocuments(store, readable, [page])).has(page))
    throw missing();
  const history = await versions(store, [page]);
  const pick = (key: string | null) =>
    key === null ? history[0] : history.find((entry) => entry.id === id(key));
  const before = pick(string(query.get("from"), 36));
  const after = pick(query.get("to"));
  if (!before || !after || history.indexOf(before) <= history.indexOf(after))
    throw missing();
  const content = await texts(store, [before.id, after.id]);
  const [older, newer] = [content.get(before.id), content.get(after.id)];
  const found = older && newer ? compare(older, newer) : [];
  const describe = ({ id, revision, published_at }: Version) => ({
    id,
    revision,
    publishedAt: published_at,
  });
  return {
    before: describe(before),
    after: describe(after),
    current: after === history[0],
    // False while the text is being prepared or when a file cannot be read.
    readable: !!older && !!newer,
    changes: found.slice(0, shownChanges).map((change) => ({
      section: change.section,
      before: change.before,
      after: change.after,
    })),
    more: Math.max(0, found.length - shownChanges),
  };
}

// Documents a person may point to as the current one or the conflicting one.
async function search(
  store: EditorStore,
  readable: Readable,
  query: URLSearchParams,
) {
  const text = (query.get("q") ?? "").slice(0, 160).trim();
  // Titles are only read after access is decided.
  const candidates = await sql<{ id: string }>`select w.id from km.wiki_pages w
    join km.editor_publications p on (p.tenant_id,p.page_id)=(w.tenant_id,w.id) and p.withdrawn_at is null
    where w.tenant_id=${store.tenant} and w.deleted_batch is null
      and not exists(select from km.knowledge_marks m
        where (m.tenant_id,m.page_id)=(w.tenant_id,w.id) and m.state='replaced')
    order by w.id`.execute(store.tx);
  const allowed = await readable(candidates.rows.map(({ id }) => id));
  const { rows } =
    await sql<Titled>`select p.page_id id,v.title from km.editor_publications p
    join km.editor_versions v on (v.tenant_id,v.page_id,v.revision)=(p.tenant_id,p.page_id,p.revision)
    where p.tenant_id=${store.tenant} and p.page_id=any(${allowed}::uuid[]) and p.withdrawn_at is null
      and (${text}='' or strpos(lower(v.title),lower(${text}))>0)
    order by lower(v.title),p.page_id limit 100`.execute(store.tx);
  const open = await published(
    store,
    rows.map(({ id }) => id),
  );
  return {
    documents: rows
      .filter(({ id }) => open.has(id))
      .slice(0, 50)
      .map(({ id, title }) => ({ id, title })),
  };
}

export async function documentHistory(
  store: EditorStore,
  readable: Readable,
  method: string,
  path: string,
  body: Record<string, unknown>,
  query: URLSearchParams,
) {
  if (path === "/v1/knowledge/documents" && method === "GET")
    return search(store, readable, query);
  const route =
    /^\/v1\/knowledge\/documents\/([^/]+)(?:\/(changes|marks|replacement)(?:\/([^/]+))?)?$/.exec(
      path,
    );
  if (!route) throw missing();
  const page = id(route[1]);
  const [, , section, leaf] = route;
  if (method === "GET" && !section) return detail(store, readable, page);
  if (method === "GET" && section === "changes" && !leaf)
    return changes(store, readable, page, query);
  // Nothing is changed, or refused with a reason, for someone who cannot read it.
  if (!(await openDocuments(store, readable, [page])).has(page))
    throw missing();
  if (method === "POST" && section === "marks" && !leaf)
    await mark(store, readable, page, body);
  else if (method === "DELETE" && section === "marks" && leaf)
    await settle(store, readable, page, id(leaf));
  else if (method === "DELETE" && section === "replacement" && !leaf)
    await restore(store, page);
  else throw missing();
  return detail(store, readable, page);
}
