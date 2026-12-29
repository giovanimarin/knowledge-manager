import { reserveGenerationSlot, type ReserveBudget } from "./admission.js";
import { readKnowledgeUsage, recordKnowledgeUsage } from "./usage.js";
import type { Selection } from "./model.js";
import { instructionPreferences } from "./instructions.js";
import { cacheKey, cacheSelection, cachedSelection } from "./model-cache.js";
import { activeConfiguration, selectableModels } from "./config.js";
import {
  chooseChanges,
  generalComplement,
  generateSelection,
} from "./model.js";
import { asksForChanges } from "./changes.js";
import { historyAnswer } from "./history-answer.js";
import { documentHistory, statuses, type Status } from "./history.js";
import { whileAuthorized } from "./authorized.js";
import { modelAllowed } from "./rollout.js";
import { assess, decisionGroups } from "../identity/policy.js";
import type { ModelProfile } from "./remote-model.js";
import { currentEmbedding, sql, unhomologatedLineage } from "@km/foundation";
import { EditorStore } from "../editor/store.js";
import { IdentityError, id, string } from "../identity/security.js";
import {
  authorizedPipeline,
  citation,
  rerank,
  type Evidence,
} from "./pipeline.js";

const clean = sql`(c.attachment_id is null or exists (
  select from km.ingest_clean_files f where (f.tenant_id,f.page_id,f.publication_id,f.id)
    =(c.tenant_id,c.page_id,g.publication_id,c.attachment_id)))`;

// Ranking is slow and gives zero without a match, so matches are found first.
const relevance = (question: string) =>
  sql`case when c.words @@ plainto_tsquery('simple',${question})
    then ts_rank_cd(c.words,plainto_tsquery('simple',${question})) else 0 end`;

const chunks = sql`from km.ingest_eligible g join km.ingest_chunks c using (tenant_id,page_id)
  join km.editor_publications p on (p.tenant_id,p.page_id,p.id)=(g.tenant_id,g.page_id,g.publication_id)`;

const columns = sql`c.id,c.page_id,g.publication_id,g.revision,c.block_id,c.ordinal,c.digest,
  c.content,c.heading,c.attachment_id,c.start_offset,c.end_offset,p.published_at`;

// A document that people marked as replaced is not used in answers.
const notReplaced = sql`not exists(select from km.knowledge_marks m
  where (m.tenant_id,m.page_id)=(g.tenant_id,g.page_id) and m.state='replaced')`;

// Excerpts chosen by the short form of their vectors for the exact comparison.
const shortlist = 600;

type SearchMode = "hybrid" | "lexical" | "semantic";

class Retrieval {
  constructor(
    private readonly store: EditorStore,
    private readonly stillAuthenticated: () => Promise<boolean>,
    private readonly channel = "web",
    private readonly audienceAllows: (
      page: string,
    ) => Promise<boolean> = async () => true,
    private readonly currentOnly = false,
  ) {}

  private get usable() {
    return this.currentOnly ? notReplaced : sql`true`;
  }

  async epoch() {
    if (!(await this.stillAuthenticated())) return undefined;
    return (
      await sql<{
        epoch: string;
      }>`select policy_epoch::text epoch from km.organizations
      where tenant_id=${this.store.tenant} and state='active'`.execute(
        this.store.tx,
      )
    ).rows[0]?.epoch;
  }

  private validEpoch(epoch: string) {
    return sql`exists(select 1 from km.organizations o where o.tenant_id=${this.store.tenant}
      and o.state='active' and o.policy_epoch=${epoch}::bigint)`;
  }

  async allows(page: string) {
    if (this.channel !== "web") {
      for (const action of ["knowledge.query", "content.read"] as const) {
        if (
          !(await assess(this.store.tx, this.store.tenant, this.store.actor, {
            action,
            resource: page,
            channel: this.channel,
            purpose: "default",
            external: true,
            allowedExternalClassifications: ["public"],
          }))
        )
          return false;
      }
      return (await this.audienceAllows(page)) && this.stillAuthenticated();
    }
    return (
      (await this.store.can("knowledge.query", page)) &&
      (await this.store.can("content.read", page))
    );
  }

  async readable(pages: string[]) {
    const { tx, tenant } = this.store;
    const groups =
      this.channel === "web"
        ? await decisionGroups(tx, tenant, pages)
        : pages.map((page) => [page]);
    const allowed = new Set<string>();
    for (const group of groups)
      if (await this.allows(group[0]!))
        for (const page of group) allowed.add(page);
    return pages.filter((page) => allowed.has(page));
  }

  async pages(
    space: string | null,
    category: string | null,
    tag: string | null,
  ) {
    // List opaque candidates without loading titles, snippets, text or vectors.
    const candidates = await sql<{ page_id: string }>`select g.page_id
      from km.ingest_eligible g join km.wiki_pages p
      on (g.tenant_id,g.page_id)=(p.tenant_id,p.id)
      where (${space}::uuid is null or p.space_id=${space})
        and (${category}::text is null or p.category=${category})
        and (${tag}::text is null or ${tag}=any(p.tags)) and ${this.usable}
      order by g.page_id`.execute(this.store.tx);
    return this.readable(candidates.rows.map(({ page_id }) => page_id));
  }

  async retrieve(question: string, pages: string[], mode: SearchMode) {
    const embedding = await currentEmbedding(this.store.tx);
    const vector =
      mode === "lexical"
        ? null
        : "[" + (await embedding.vector(question)).join(",") + "]";
    // Recheck authorization after query embedding and before loading any evidence.
    const epoch = await this.epoch();
    if (!epoch) return [];
    const authorized = await this.readable(pages);
    if (!authorized.length) return [];
    const allowed = sql`g.tenant_id=${this.store.tenant} and c.page_id=any(${authorized}::uuid[])
      and g.profile=${embedding.profile} and c.profile=g.profile and ${clean} and ${this.validEpoch(epoch)}`;

    // The short form loses too much of a small vector, which is quick anyway.
    const closeness =
      (vector?.split(",").length ?? 0) < 256
        ? sql`v.embedding <=> ${vector}::public.vector`
        : sql`v.bits::bit varying operator(public.<~>) public.binary_quantize(${vector}::public.vector)`;

    return (
      // Only identifiers are ranked. The text of a large base is not loaded.
      (
        await sql<Evidence>`
      with lexical as (
        select page_id,id,row_number() over(order by score desc,page_id,id)::int lexical_rank from (
          select c.page_id,c.id,${relevance(question)} score ${chunks}
          where ${mode !== "semantic"} and c.words @@ plainto_tsquery('simple',${question}) and ${allowed}
          order by score desc,c.page_id,c.id limit 30) l where score>0
      ), near as materialized (
        select c.page_id,c.id,c.digest ${chunks}
        join km.ingest_vectors v on (c.tenant_id,c.profile,c.digest)=(v.tenant_id,v.profile,v.digest)
        where ${mode !== "lexical"} and ${allowed} order by ${closeness},c.page_id,c.id limit ${shortlist}
      ), semantic as (
        select page_id,id,similarity,row_number() over(order by similarity desc,page_id,id)::int vector_rank from (
          select n.page_id,n.id,1 - (v.embedding <=> ${vector}::public.vector) similarity from near n
          join km.ingest_vectors v on (v.tenant_id,v.profile,v.digest)=(${this.store.tenant}::uuid,${embedding.profile},n.digest)
          order by similarity desc nulls last,n.page_id,n.id limit 30) s where similarity>=0.32
      )
      select ${columns},r.lexical_rank,r.vector_rank,coalesce(r.similarity,0) similarity
      from (select page_id,id,lexical_rank,vector_rank,similarity from lexical l
        full join semantic s using(page_id,id)) r
      join km.ingest_chunks c on (c.tenant_id,c.page_id,c.id)=(${this.store.tenant}::uuid,r.page_id,r.id)
      join km.ingest_eligible g on (g.tenant_id,g.page_id)=(c.tenant_id,c.page_id)
      join km.editor_publications p on (p.tenant_id,p.page_id,p.id)=(g.tenant_id,g.page_id,g.publication_id)
      order by least(r.lexical_rank,r.vector_rank),c.page_id,c.id`.execute(
          this.store.tx,
        )
      ).rows
    );
  }

  async expand(
    question: string,
    ranked: Evidence[],
    space: string | null,
    limit = 4800,
    // Written answers need the end of every sentence they may quote.
    whole = false,
  ) {
    const epoch = await this.epoch();
    if (!epoch || !(await this.revalidate(ranked))) return [];
    const anchors = ranked
      .slice(0, whole ? ranked.length : 2)
      .map(({ page_id, publication_id, block_id, ordinal }) => ({
        page_id,
        publication_id,
        block_id,
        ordinal,
      }));
    const adjacent = (
      await sql<Evidence>`
      select distinct ${columns},null lexical_rank,null vector_rank,0 similarity ${chunks}
      join jsonb_to_recordset(${JSON.stringify(anchors)}::jsonb) as a(page_id uuid,publication_id uuid,block_id uuid,ordinal int)
        on (g.page_id,g.publication_id,c.block_id)=(a.page_id,a.publication_id,a.block_id)
      where g.tenant_id=${this.store.tenant} and abs(c.ordinal-a.ordinal)=1
        and ${clean} and ${this.validEpoch(epoch)}
      order by c.page_id,c.ordinal,c.id`.execute(this.store.tx)
    ).rows;
    if (whole) {
      const order = (row: Evidence) => {
        const near = ranked.findIndex(
          (entry) =>
            entry.page_id === row.page_id &&
            entry.block_id === row.block_id &&
            Math.abs(entry.ordinal - row.ordinal) === 1,
        );
        // Continuations come first, then the text before the best results.
        return near + (row.ordinal > ranked[near]!.ordinal ? 0 : ranked.length);
      };
      adjacent.sort((a, b) => order(a) - order(b));
    }
    // Resolve only opaque relationship endpoints before checking page access.
    const related = (
      await sql<{ page_id: string }>`select distinct
        case when source_id=any(${anchors.map((anchor) => anchor.page_id)}::uuid[])
          then target_id else source_id end page_id
        from km.wiki_relations where tenant_id=${this.store.tenant}
        and (source_id=any(${anchors.map((anchor) => anchor.page_id)}::uuid[])
          or target_id=any(${anchors.map((anchor) => anchor.page_id)}::uuid[]))
        order by page_id limit 32`.execute(this.store.tx)
    ).rows;
    const rankedPages = new Set(ranked.map((entry) => entry.page_id));
    const linkedEpoch = related.length ? await this.epoch() : undefined;
    const linked = [];
    for (const { page_id } of related) {
      if (
        !rankedPages.has(page_id) &&
        (await this.allows(page_id)) &&
        (space === null ||
          (
            await sql`select 1 from km.wiki_pages where id=${page_id} and space_id=${space}`.execute(
              this.store.tx,
            )
          ).rows.length)
      )
        linked.push(page_id);
    }
    const linkedEntries =
      linkedEpoch && linked.length
        ? (
            await sql<Evidence>`
      select distinct on (c.page_id) ${columns},null lexical_rank,null vector_rank,0 similarity
      ${chunks}
      where g.tenant_id=${this.store.tenant} and c.page_id=any(${linked}::uuid[])
        and ${this.usable} and ${clean} and ${this.validEpoch(linkedEpoch)}
      order by c.page_id, ${relevance(question)} desc, c.ordinal,c.id
    `.execute(this.store.tx)
          ).rows
        : [];
    if (linkedEntries.length && !(await this.revalidate(linkedEntries)))
      return [];
    const context = [...ranked];
    const included = new Set(ranked.map((row) => row.digest));
    let budget =
      limit -
      ranked.reduce(
        (size, row) => size + Buffer.byteLength(JSON.stringify(row)),
        0,
      );
    for (const row of [...adjacent, ...rerank(question, linkedEntries)]) {
      if (included.has(row.digest) || context.length >= 10) continue;
      const bytes = Buffer.byteLength(JSON.stringify(row));
      if (bytes > budget) continue;
      budget -= bytes;
      included.add(row.digest);
      context.push(row);
    }
    return context;
  }

  async revalidate(evidence: Evidence[]) {
    const epoch = await this.epoch();
    if (!epoch) return false;
    const pages = new Set(evidence.map((row) => row.page_id));
    for (const page of pages) if (!(await this.allows(page))) return false;
    const expected = JSON.stringify(
      evidence.map((row) => ({
        id: row.id,
        page_id: row.page_id,
        publication_id: row.publication_id,
        digest: row.digest,
      })),
    );
    const valid = await sql<{ count: number }>`
      select count(*)::int ${chunks}
      join jsonb_to_recordset(${expected}::jsonb) as e(id text,page_id uuid,publication_id uuid,digest text)
        on (c.id,c.page_id,g.publication_id,c.digest)=(e.id,e.page_id,e.publication_id,e.digest)
      where g.tenant_id=${this.store.tenant} and ${this.usable} and ${clean} and ${this.validEpoch(epoch)}`.execute(
      this.store.tx,
    );
    return valid.rows[0]?.count === evidence.length;
  }

  // One excerpt of each page and file, to tie a history to the current version.
  async first(pages: string[]) {
    const epoch = await this.epoch();
    const authorized = epoch ? await this.readable(pages) : [];
    if (!epoch || !authorized.length) return [];
    return (
      await sql<Evidence>`select distinct on (c.page_id,c.attachment_id) ${columns},null lexical_rank,null vector_rank,0 similarity
        ${chunks} where g.tenant_id=${this.store.tenant} and c.page_id=any(${authorized}::uuid[])
          and ${clean} and ${this.validEpoch(epoch)} order by c.page_id,c.attachment_id nulls first,c.ordinal,c.id`.execute(
        this.store.tx,
      )
    ).rows;
  }

  async mayDispatch(profile: ModelProfile, entries: Evidence[]) {
    if (profile.provider === "ollama") return true;
    const allowed = profile.settings.allowedClassifications ?? [];
    // User queries and their glossary are treated as at least internal.
    if (!allowed.includes("internal")) return false;
    for (const resource of new Set(entries.map((entry) => entry.page_id))) {
      for (const action of ["knowledge.query", "content.read"] as const) {
        if (
          !(await assess(this.store.tx, this.store.tenant, this.store.actor, {
            action,
            resource,
            channel: "web",
            purpose: "default",
            external: true,
            allowedExternalClassifications: allowed,
          }))
        )
          return false;
      }
    }
    return true;
  }

  async resolve(page: string, publication: string, chunk: string) {
    const epoch = await this.epoch();
    if (!epoch || !(await this.allows(page))) throw new IdentityError(404);
    const evidence = (
      await sql<Evidence>`
      select ${columns},null lexical_rank,null vector_rank,0 similarity ${chunks}
      where g.tenant_id=${this.store.tenant} and g.page_id=${page} and g.publication_id=${publication}
        and c.id=${chunk} and ${clean} and ${this.validEpoch(epoch)}`.execute(
        this.store.tx,
      )
    ).rows[0];
    if (!evidence || !(await this.revalidate([evidence])))
      throw new IdentityError(404);
    return citation(evidence);
  }
}

type Cited = { attachmentId?: string | null };
type Origin = { provider: string; title: string; url: string | null };

// Tells where the text of a cited source document came from. It runs last, so
// the extra data never competes with excerpts for the space of the model.
export async function withOrigins<T extends Cited>(
  store: EditorStore,
  citations: T[],
): Promise<(T & { origin?: Origin })[]> {
  const files = citations.flatMap(({ attachmentId }) =>
    attachmentId ? [attachmentId] : [],
  );
  if (!files.length) return citations;
  const { rows } = await sql<
    Origin & { id: string }
  >`select a.id,s.provider,s.title,a.origin_url url from km.wiki_attachments a
    join km.wiki_pages w on (w.tenant_id,w.id)=(a.tenant_id,a.page_id)
    join km.ingest_sources s on (s.tenant_id,s.id)=(w.tenant_id,w.source_id)
    where a.tenant_id=${store.tenant} and a.id=any(${files}::uuid[])`.execute(
    store.tx,
  );
  const origins = new Map(rows.map(({ id, ...origin }) => [id, origin]));
  return citations.map((entry) => {
    const origin = entry.attachmentId && origins.get(entry.attachmentId);
    return origin ? { ...entry, origin } : entry;
  });
}

export const withStatuses = <T extends { pageId: string }>(
  citations: T[],
  known: Map<string, Status>,
): (T & { status?: Status })[] =>
  citations.map((entry) => {
    const status = known.get(entry.pageId);
    return status ? { ...entry, status } : entry;
  });

// Documents closest to a question among those the person can read.
export async function nearestDocuments(
  store: EditorStore,
  stillAuthenticated: () => Promise<boolean>,
  question: string,
  space: string | null,
) {
  const retrieval = new Retrieval(store, stillAuthenticated);
  const found = await retrieval.retrieve(
    question,
    await retrieval.pages(space, null, null),
    "hybrid",
  );
  const pages = rerank(question, found).map(({ page_id }) => page_id);
  return [...new Set(pages)].slice(0, 5);
}

// What people decided about the documents of an answer, for whoever reads it.
export async function documentStatuses(
  store: EditorStore,
  stillAuthenticated: () => Promise<boolean>,
  pages: string[],
) {
  const retrieval = new Retrieval(store, stillAuthenticated);
  return statuses(store, (some) => retrieval.readable(some), pages);
}

export type SourceRef = {
  // An earlier version shown as history. It is expected to be replaced.
  past?: boolean;
  pageId: string;
  publicationId: string;
  id: string;
  attachmentId?: string | null;
};

const sourceKey = (source: SourceRef) => source.publicationId + ":" + source.id;

export type PageAccess = { epoch?: string; pages: Map<string, boolean> };

// Repeats the decisions of a whole reading before it leaves the server.
export async function accessUnchanged(
  store: EditorStore,
  stillAuthenticated: () => Promise<boolean>,
  access: PageAccess,
) {
  const retrieval = new Retrieval(store, stillAuthenticated);
  for (const [page, allowed] of access.pages)
    if (allowed && !(await retrieval.allows(page))) return false;
  return (
    access.epoch === undefined || access.epoch === (await retrieval.epoch())
  );
}

// Tells which stored sources are still current and which were replaced by a
// newer version. Returns null when any of them is withdrawn, expired, blocked
// or out of reach, because the stored answer must then stay hidden.
export async function storedSources(
  store: EditorStore,
  stillAuthenticated: () => Promise<boolean>,
  sources: SourceRef[],
  access: PageAccess = { pages: new Map() },
) {
  const retrieval = new Retrieval(store, stillAuthenticated);
  const epoch = await retrieval.epoch();
  if (!epoch) return null;
  // A decision is only reused under the policy that produced it, and a reading
  // that spans two policies is discarded as a whole.
  access.epoch ??= epoch;
  if (access.epoch !== epoch) return null;
  for (const { pageId } of sources) {
    if (!access.pages.has(pageId))
      access.pages.set(pageId, await retrieval.allows(pageId));
    if (!access.pages.get(pageId)) return null;
  }
  const states = new Map<string, "current" | "changed">();
  if (!sources.length) return states;
  const wanted = sql`jsonb_to_recordset(${JSON.stringify(
    sources.map(({ pageId, publicationId, id, attachmentId }) => ({
      page_id: pageId,
      publication_id: publicationId,
      id,
      attachment_id: attachmentId ?? null,
      // Older records do not say whether the source came from a file.
      origin_known: attachmentId !== undefined,
    })),
  )}::jsonb) as e(page_id uuid,publication_id uuid,id text,attachment_id uuid,origin_known boolean)`;
  const { rows } = await sql<{
    publication_id: string;
    id: string;
    current: boolean;
    replaced: boolean;
  }>`select e.publication_id,e.id,
    exists(select 1 ${chunks} where g.tenant_id=${store.tenant}
      and (c.id,c.page_id,g.publication_id)=(e.id,e.page_id,e.publication_id) and ${clean}) as current,
    (e.origin_known and not ${unhomologatedLineage(store.tenant, sql`e.page_id`)}
      and not exists(select from km.ingest_origin_denials d
        where (d.tenant_id,d.page_id)=(${store.tenant}::uuid,e.page_id))
      and exists(select from km.wiki_pages w
        where (w.tenant_id,w.id)=(${store.tenant}::uuid,e.page_id) and w.deleted_batch is null)
      and exists(
        -- Publishing a version withdraws the previous one in the same
        -- transaction, so both share one timestamp. A withdrawal does not.
        with recursive versions as (
          select p.id,p.withdrawn_at,p.expires_at,0 as steps from km.editor_publications p
          where (p.tenant_id,p.page_id,p.id)=(${store.tenant}::uuid,e.page_id,e.publication_id)
            and (p.expires_at is null or p.expires_at>statement_timestamp())
          union
          select n.id,n.withdrawn_at,n.expires_at,v.steps+1 from versions v
          join km.editor_publications n on n.tenant_id=${store.tenant}
            and n.page_id=e.page_id and n.published_at=v.withdrawn_at and n.id<>v.id
          where v.steps<1000 and (v.expires_at is null or v.expires_at>v.withdrawn_at)
        ) select from versions v where v.steps>0 and v.withdrawn_at is null
          and (v.expires_at is null or v.expires_at>statement_timestamp())
          and (e.attachment_id is null or exists(select from km.ingest_clean_files f
            where (f.tenant_id,f.page_id,f.publication_id,f.id)
              =(${store.tenant}::uuid,e.page_id,v.id,e.attachment_id))
            -- Each version of a source document is a new file. The one that was
            -- read must still be stored and approved by the scanner.
            or exists(select from km.wiki_attachments a
              join km.wiki_pages w on (w.tenant_id,w.id)=(a.tenant_id,a.page_id)
              where (a.tenant_id,a.page_id,a.id)=(${store.tenant}::uuid,e.page_id,e.attachment_id)
                and a.scan_state='clean' and w.source_id is not null))
      )) as replaced
    from ${wanted}`.execute(store.tx);
  for (const row of rows) {
    if (!row.current && !row.replaced) return null;
    states.set(
      sourceKey({ publicationId: row.publication_id, id: row.id, pageId: "" }),
      row.current ? "current" : "changed",
    );
  }
  if (!sources.every((source) => states.has(sourceKey(source)))) return null;
  return epoch === (await retrieval.epoch()) ? states : null;
}

export const sourceChanged = (
  states: Map<string, "current" | "changed">,
  source: SourceRef,
) => states.get(sourceKey(source)) === "changed";

export async function knowledge(
  store: EditorStore,
  method: string,
  path: string,
  body: Record<string, unknown>,
  query: URLSearchParams,
  stillAuthenticated: () => Promise<boolean>,
  reserveBudget: ReserveBudget,
  privateAttachmentContext = "",
  allowRemote = true,
  previousQuestion = "",
  channel = "web",
  audienceAllows?: (page: string) => Promise<boolean>,
  webChat = false,
) {
  const started = performance.now();
  if (method === "GET" && path === "/v1/knowledge/model-options") {
    const value = query.get("scope");
    const scope = value === null ? null : id(value);
    if (
      !(await stillAuthenticated()) ||
      !(await assess(store.tx, store.tenant, store.actor, {
        action: "knowledge.query",
        resource: scope,
        channel: "web",
        purpose: "default",
        external: false,
      }))
    )
      throw new IdentityError(404);
    return selectableModels(store, scope);
  }
  if (method === "GET" && path === "/v1/knowledge/usage")
    return readKnowledgeUsage(store);
  if (
    path === "/v1/knowledge/documents" ||
    path.startsWith("/v1/knowledge/documents/")
  ) {
    if (!(await stillAuthenticated())) throw new IdentityError(404);
    const reader = new Retrieval(store, stillAuthenticated);
    return documentHistory(
      store,
      (some) => reader.readable(some),
      method,
      path,
      body,
      query,
    );
  }
  const answer = method === "POST" && path === "/v1/knowledge/answers";
  const retrieval = new Retrieval(
    store,
    stillAuthenticated,
    channel,
    audienceAllows,
    answer,
  );
  const reference =
    /^\/v1\/knowledge\/citations\/([^/]+)\/([^/]+)\/([a-f0-9]{64})$/.exec(path);
  if (method === "GET" && reference)
    return retrieval.resolve(id(reference[1]), id(reference[2]), reference[3]!);
  const search = method === "GET" && path === "/v1/search";
  const general = method === "POST" && path === "/v1/knowledge/general";
  if (!search && !answer && !general) throw new IdentityError(404);
  const question = string(search ? query.get("q") : body.question, 1000);
  const scope = search ? query.get("scope") : body.scope;
  const space = scope == null ? null : id(scope);
  const category = search ? query.get("category") : null;
  const tag = search ? query.get("tag") : null;
  const pages = async () =>
    (await stillAuthenticated())
      ? retrieval.pages(
          space,
          category === null ? null : string(category, 80),
          tag === null ? null : string(tag, 80),
        )
      : [];
  const mode = (search ? query.get("mode") : body.mode) ?? "hybrid";
  if (mode !== "hybrid" && mode !== "lexical" && mode !== "semantic")
    throw new IdentityError(400);
  const retrieve = async (authorized: string[]) => {
    const direct = await retrieval.retrieve(question, authorized, mode);
    if (direct.length || !previousQuestion) return direct;
    return retrieval.retrieve(previousQuestion, authorized, mode);
  };
  const revalidate = (entries: Evidence[]) => retrieval.revalidate(entries);
  const preferences =
    answer && body.preferences !== undefined
      ? instructionPreferences(body.preferences)
      : {};
  if (general) {
    const epoch = await retrieval.epoch();
    const allowed = async () =>
      !!epoch &&
      epoch === (await retrieval.epoch()) &&
      (await assess(store.tx, store.tenant, store.actor, {
        action: "knowledge.query",
        resource: space,
        channel: "web",
        purpose: "default",
        external: false,
      }));
    if (!(await allowed())) throw new IdentityError(403);
    const { model } = await activeConfiguration(
      store,
      space,
      {},
      null,
      webChat,
    );
    if (
      !model ||
      model.provider !== "ollama" ||
      !model.settings.allowGeneralComplement
    )
      throw new IdentityError(409);
    await reserveGenerationSlot(store.tx, store.tenant);
    const result = await whileAuthorized(allowed, (signal) =>
      generalComplement(store.tenant, model, question, signal),
    );
    if (!(await allowed())) throw new IdentityError(403);
    if (!result) throw new IdentityError(502);
    await recordKnowledgeUsage(
      store,
      "answer",
      started,
      result.usage,
      model.id,
    );
    if (!(await allowed())) throw new IdentityError(403);
    return { source: "general", ...result, citations: [] };
  }
  if (answer) {
    const extract = (entries: Evidence[]): Selection => ({
      disposition: "partial",
      indices: entries.slice(0, 3).map((_, index) => index),
    });
    let usage: Selection["usage"];
    let meteredModel: string | undefined;
    let lastEvidence: Evidence[] = [];
    const check = async (entries: Evidence[]) => {
      lastEvidence = entries;
      return revalidate(entries);
    };
    // Written answers read more excerpts than the list of loose ones.
    const written = modelAllowed(store.tenant, "ollama", webChat);
    if (written && channel === "web" && asksForChanges(question)) {
      const past = new Retrieval(store, stillAuthenticated);
      const history = await historyAnswer(store, question, {
        readable: (some) => past.readable(some),
        pages: async () =>
          (await stillAuthenticated()) ? past.pages(space, null, null) : [],
        retrieve: async (some) =>
          rerank(question, await past.retrieve(question, some, mode), 9500),
        current: (some) => past.first(some),
        revalidate: (entries) => past.revalidate(entries),
        choose: async (entries, candidates) => {
          const { model } = await activeConfiguration(
            store,
            space,
            preferences,
            body.modelRevision == null ? null : id(body.modelRevision),
            webChat,
          );
          if (model?.provider !== "ollama") return null;
          const epoch = await past.epoch();
          const allowed = async () =>
            !!epoch &&
            epoch === (await past.epoch()) &&
            (await past.revalidate(entries));
          await reserveGenerationSlot(store.tx, store.tenant);
          const chosen = await whileAuthorized(allowed, (cancellation) =>
            chooseChanges(
              store.tenant,
              model,
              question,
              candidates,
              cancellation,
            ),
          );
          if (!chosen) {
            if (await allowed()) throw new IdentityError(502);
            return null;
          }
          usage = chosen.usage;
          meteredModel = model.id;
          return chosen.indices;
        },
      });
      if (history) {
        await recordKnowledgeUsage(
          store,
          "answer",
          started,
          usage,
          meteredModel,
        );
        return {
          ...history,
          citations: await withOrigins(store, history.citations),
        };
      }
    }
    const result = await authorizedPipeline(question, {
      ...(written ? { budget: 8000 } : {}),
      authorizedPages: pages,
      retrieve,
      revalidate: check,
      expand: (entries) =>
        retrieval.expand(
          question,
          entries,
          space,
          written ? 9500 : 4800,
          written,
        ),
      generate: async (entries) => {
        const epoch = await retrieval.epoch();
        if (!epoch) return { disposition: "abstained", indices: [] };
        const configured = await activeConfiguration(
          store,
          space,
          preferences,
          body.modelRevision == null ? null : id(body.modelRevision),
          webChat,
        );
        if (!(await revalidate(entries)))
          return { disposition: "abstained", indices: [] };
        const model = configured.model;
        if (model) {
          const dispatchAllowed = () =>
            (!allowRemote || privateAttachmentContext) &&
            model.provider !== "ollama"
              ? Promise.resolve(false)
              : retrieval.mayDispatch(model, entries);
          if (!(await dispatchAllowed()))
            return { disposition: "abstained", indices: [] };
          const promptPreferences = {
            ...configured.preferences,
            ...(privateAttachmentContext ? { privateAttachmentContext } : {}),
            ...(previousQuestion ? { previousQuestion } : {}),
          };
          const actor = store.actor;
          const principal =
            actor.kind === "member"
              ? "member:" + actor.member.id
              : "service:" + actor.service.id;
          const key = cacheKey(
            store.tenant,
            principal,
            epoch,
            question,
            {
              model_revision: configured.model_revision,
              instruction_revision: configured.instruction_revision,
              preferences: promptPreferences,
            },
            entries,
          );
          if (
            !(await revalidate(entries)) ||
            !(await dispatchAllowed()) ||
            epoch !== (await retrieval.epoch())
          )
            return { disposition: "abstained", indices: [] };
          const cached = cachedSelection(key);
          if (cached) {
            usage = cached.usage;
            meteredModel = model.id;
            return cached;
          }
          await reserveGenerationSlot(store.tx, store.tenant);
          const allowed = async () =>
            epoch === (await retrieval.epoch()) &&
            (await revalidate(entries)) &&
            (await dispatchAllowed());
          const fresh = await whileAuthorized(allowed, (cancellation) =>
            generateSelection(
              store.tenant,
              model,
              question,
              entries,
              promptPreferences,
              {
                cancellation,
                reserveBudget,
                authorize: allowed,
              },
            ),
          );
          if (!fresh) {
            if (model.settings.allowExtractiveFallback && (await allowed()))
              return extract(entries);
            // A slow or failed model is an error, not missing knowledge.
            if (await allowed()) throw new IdentityError(502);
            return { disposition: "abstained", indices: [] };
          }
          usage = fresh.usage;
          meteredModel = model.id;
          if (
            !(await revalidate(entries)) ||
            !(await dispatchAllowed()) ||
            epoch !== (await retrieval.epoch())
          )
            return { disposition: "abstained", indices: [] };
          cacheSelection(key, fresh);
          return fresh;
        }
        return extract(entries);
      },
    });
    await recordKnowledgeUsage(store, "answer", started, usage, meteredModel);
    if (result.citations.length && !(await revalidate(lastEvidence))) {
      return { state: "abstained", answer: [], citations: [] };
    }
    return {
      ...result,
      citations: await withOrigins(store, result.citations),
    };
  }
  const authorized = await pages();
  const results = authorized.length ? await retrieve(authorized) : [];
  const ranked =
    results.length && (await revalidate(results))
      ? rerank(question, results)
      : [];
  await recordKnowledgeUsage(store, "search", started);
  return {
    results:
      ranked.length && (await revalidate(ranked))
        ? withStatuses(
            await withOrigins(store, ranked.map(citation)),
            await statuses(
              store,
              (some) => retrieval.readable(some),
              ranked.map(({ page_id }) => page_id),
            ),
          )
        : [],
  };
}
