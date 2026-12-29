import { refusePausedAi } from "../knowledge/rollout.js";
import { recordNotification } from "../channels/notifications.js";
import { sentQuestions } from "../gaps/gaps.js";
import { createHash, randomUUID } from "node:crypto";
import type { ServerResponse } from "node:http";
import { setTimeout as pause } from "node:timers/promises";
import { nativeExtract, sql } from "@km/foundation";
import { EditorStore } from "../editor/store.js";
import {
  IdentityError,
  id,
  seal,
  string,
  unseal,
} from "../identity/security.js";
import { assess, localMember, requireEnrollment } from "../identity/policy.js";
import type { Sessions } from "../identity/sessions.js";
import { modelBudget } from "../knowledge/admission.js";
import { importItem, measuredPdf, pdf } from "../wiki/conversions.js";
import { Wiki } from "../wiki/wiki.js";
import {
  accessUnchanged,
  documentStatuses,
  knowledge,
  sourceChanged,
  storedSources,
  withOrigins,
  withStatuses,
  type PageAccess,
} from "../knowledge/retrieval.js";
import {
  answerSources,
  turnEvents,
  visibleAnswer,
  type Answer,
  type TurnState,
} from "./protocol.js";

type Payload = {
  message: string;
  answerMode?: "corporate" | "general";
  scope: string | null;
  mode: string;
  modelRevision: string | null;
  branchFrom: string | null;
  attachmentIds: string[];
};
type Turn = {
  id: string;
  conversation_id: string;
  parent_id: string | null;
  state: TurnState;
  origin: string;
  payload: Payload;
  result: Answer | null;
  created_at: string;
  feedback: string | null;
};
type AuthCheck = () => Promise<boolean>;
type ExportJob = {
  id: string;
  conversation_id: string;
  format: string;
  created_at: Date;
  state: string;
  ciphertext: string | null;
};

export class Chat {
  constructor(private readonly sessions: Sessions) {}

  private withStore<T>(
    auth: unknown,
    fn: (store: EditorStore, fresh: AuthCheck) => Promise<T>,
  ) {
    return this.sessions.withActor(
      auth,
      (tx, tenant, actor, fresh) => {
        localMember(actor);
        requireEnrollment(actor);
        return fn(new EditorStore(tx, tenant, actor), fresh);
      },
      true,
      false,
      true,
    );
  }

  private async owner(store: EditorStore, conversation: string) {
    const visible = (
      await sql<{ id: string }>`select id from km.conversations
      where id=${conversation} and owner_id=${store.member} and deleted_at is null`.execute(
        store.tx,
      )
    ).rows[0];
    if (!visible) throw new IdentityError(404);
  }

  private async turn(store: EditorStore, key: string) {
    const record = (
      await sql<Turn>`select t.* from km.conversation_turns t
      join km.conversations c on (c.tenant_id,c.id)=(t.tenant_id,t.conversation_id)
      where t.id=${key} and c.owner_id=${store.member} and c.deleted_at is null`.execute(
        store.tx,
      )
    ).rows[0];
    if (!record) throw new IdentityError(404);
    return record;
  }

  private async epoch(store: EditorStore) {
    return (
      await sql<{
        epoch: string;
      }>`select policy_epoch::text epoch from km.organizations
      where tenant_id=${store.tenant} and state='active'`.execute(store.tx)
    ).rows[0]?.epoch;
  }

  private async authorizedAnswer(
    store: EditorStore,
    record: Turn,
    fresh: AuthCheck,
    // Reading an old answer accepts a replaced source. Sharing it does not.
    reading?: PageAccess,
  ) {
    if (!(await fresh()) || record.state !== "completed" || !record.result)
      return null;
    const epoch = await this.epoch(store);
    if (!epoch) return null;
    if (
      record.payload.answerMode === "general" &&
      !(await assess(store.tx, store.tenant, store.actor, {
        action: "knowledge.query",
        resource: record.payload.scope,
        channel: "web",
        purpose: "default",
        external: false,
      }))
    )
      return null;
    if (
      record.payload.scope &&
      !(await store.can("knowledge.query", record.payload.scope))
    )
      return null;
    try {
      if (record.payload.attachmentIds.length)
        await this.attachments(
          store,
          record.conversation_id,
          record.payload.attachmentIds,
        );
    } catch (error) {
      if (
        error instanceof IdentityError &&
        [401, 403, 404].includes(error.status)
      )
        return null;
      throw error;
    }
    const sources = answerSources(record.result);
    const states = await storedSources(store, fresh, sources, reading);
    if (!states) return null;
    // Earlier versions shown as history were already replaced when it was
    // written. Only the version that was current then can change the answer.
    let changed = sources.some(
      (source) => !source.past && sourceChanged(states, source),
    );
    if (!reading && changed) return null;
    const { citations, state } = record.result;
    const pages = [...new Set(citations.map(({ pageId }) => pageId))];
    const known = reading
      ? await documentStatuses(store, fresh, pages)
      : new Map();
    changed ||=
      state !== "history" &&
      pages.some((page) => known.get(page)?.state === "replaced");
    const markable = new Set<string>();
    if (reading && state === "contradiction")
      for (const page of pages)
        if (await store.can("content.publish", page)) markable.add(page);
    const complete = withStatuses(
      await withOrigins(store, citations),
      known,
    ).map((citation) => ({
      ...citation,
      changed: state !== "history" && sourceChanged(states, citation),
      ...(markable.has(citation.pageId) ? { mayMark: true } : {}),
    }));
    if (!(await fresh()) || epoch !== (await this.epoch(store))) return null;
    return { ...record.result, changed, citations: complete };
  }

  async attachChannelDocument(
    store: EditorStore,
    conversation: string,
    body: Record<string, unknown>,
  ) {
    await this.owner(store, conversation);
    return this.upload(store, conversation, body, true);
  }

  async answerChannel(
    store: EditorStore,
    question: string,
    channel: string,
    fresh: AuthCheck,
    conversation: string,
    attachments: string[],
    audienceAllows?: (page: string) => Promise<boolean>,
    parent?: string | null,
  ) {
    if (!(await fresh())) return null;
    const privateContext = attachments.length
      ? await this.attachments(store, conversation, attachments)
      : "";
    const previousQuestion =
      parent && (await this.renderChannel(store, parent, channel, fresh))
        ? (await this.turn(store, parent)).payload.message.slice(0, 300)
        : "";
    return (await knowledge(
      store,
      "POST",
      "/v1/knowledge/answers",
      { question },
      new URLSearchParams(),
      fresh,
      modelBudget(this.sessions.dependencies, store.tenant),
      privateContext,
      false,
      previousQuestion,
      channel,
      audienceAllows,
    )) as Answer;
  }

  async renderChannel(
    store: EditorStore,
    key: string,
    channel: string,
    fresh: AuthCheck,
    audienceAllows?: (page: string) => Promise<boolean>,
  ) {
    let turn: Turn;
    try {
      turn = await this.turn(store, key);
    } catch (error) {
      if (error instanceof IdentityError && error.status === 404) return null;
      throw error;
    }
    if (
      turn.origin !== channel ||
      turn.payload.attachmentIds.length ||
      !turn.result ||
      turn.state !== "completed" ||
      !(await fresh())
    )
      return null;
    const epoch = await this.epoch(store);
    try {
      for (const citation of answerSources(turn.result)) {
        await knowledge(
          store,
          "GET",
          "/v1/knowledge/citations/" +
            citation.pageId +
            "/" +
            citation.publicationId +
            "/" +
            citation.id,
          {},
          new URLSearchParams(),
          fresh,
          modelBudget(this.sessions.dependencies, store.tenant),
          "",
          false,
          "",
          channel,
          audienceAllows,
        );
      }
    } catch (error) {
      if (
        error instanceof IdentityError &&
        [401, 403, 404].includes(error.status)
      )
        return null;
      throw error;
    }
    if (!epoch || epoch !== (await this.epoch(store)) || !(await fresh()))
      return null;
    if (!turn.result.citations.length && turn.result.answer.length) return null;
    return (
      turn.result.answer.map(({ text }) => text).join("\n") ||
      "Não encontrei evidências autorizadas para responder."
    );
  }

  async channelFeedback(
    store: EditorStore,
    turn: string,
    value: "helpful" | "unhelpful",
    fresh: AuthCheck,
  ) {
    const record = await this.turn(store, turn);
    if (record.state !== "completed" || !(await fresh())) return;
    await this.feedback(store, record, value);
  }

  private async feedback(
    store: EditorStore,
    record: Turn,
    value: "helpful" | "unhelpful",
  ) {
    await sql`update km.conversation_turns set feedback=${value} where id=${record.id}`.execute(
      store.tx,
    );
    if (value === "unhelpful" && store.member)
      await recordNotification(store.tx, store.tenant, store.member, {
        key: "knowledge-gap:" + record.id,
        category: "gap",
        critical: false,
        ...(record.payload.scope ? { resource: record.payload.scope } : {}),
      });
  }

  async dispatch(
    auth: unknown,
    method: string,
    path: string,
    body: Record<string, unknown>,
    query: URLSearchParams,
    key: unknown,
  ) {
    const result = await this.withStore(auth, async (store, fresh) => {
      if (path === "/v1/conversations") {
        if (method === "GET") {
          const q = query.get("q")?.slice(0, 120) ?? "";
          const archived = query.get("archived") === "true";
          return (
            await sql`select c.id,c.title,c.favorite,c.archived,c.updated_at from km.conversations c
            where c.owner_id=${store.member} and c.deleted_at is null and c.archived=${archived}
            and (${q}='' or strpos(lower(c.title),lower(${q}))>0 or exists (
              select from km.conversation_turns t where (t.tenant_id,t.conversation_id)=(c.tenant_id,c.id)
              and strpos(lower(t.payload->>'message'),lower(${q}))>0))
            order by c.favorite desc,c.updated_at desc,c.id limit 100`.execute(
              store.tx,
            )
          ).rows;
        }
        if (method === "POST") {
          return (
            await sql`insert into km.conversations (tenant_id,id,owner_id,title)
            values (${store.tenant},${randomUUID()},${store.member},${string(body.title ?? "Nova conversa", 120)})
            returning id,title,favorite,archived`.execute(store.tx)
          ).rows[0];
        }
      }
      const route =
        /^\/v1\/conversations\/([^/]+)(?:\/(turns|attachments|shares|exports))?$/.exec(
          path,
        );
      if (route) {
        const conversation = id(route[1]);
        if (method === "GET" && !route[2] && query.get("shared") === "true")
          return this.shared(store, conversation, fresh);
        await this.owner(store, conversation);
        if (method === "GET" && !route[2]) {
          const detail = (
            await sql<{
              id: string;
              title: string;
              favorite: boolean;
              archived: boolean;
              classification: string;
            }>`select id,title,favorite,archived,classification from km.conversations where id=${conversation}`.execute(
              store.tx,
            )
          ).rows[0];
          const before = query.get("before");
          if (
            before &&
            (await this.turn(store, id(before))).conversation_id !==
              conversation
          )
            throw new IdentityError(404);
          const { rows } = await sql<Turn>`select * from km.conversation_turns
            where conversation_id=${conversation} and (${before}::uuid is null or (created_at,id) <
              (select created_at,id from km.conversation_turns where id=${before}))
            order by created_at desc,id desc limit 41`.execute(store.tx);
          const previous = rows.length > 40 ? rows[39]!.id : null;
          if (previous) rows.pop();
          const turns = [];
          const access: PageAccess = { pages: new Map() };
          const sent = await sentQuestions(
            store,
            rows.map(({ id }) => id),
          );
          for (const turn of rows.reverse()) {
            const answer = await this.authorizedAnswer(
              store,
              turn,
              fresh,
              access,
            );
            turns.push({
              id: turn.id,
              parentId: turn.parent_id,
              origin: turn.origin,
              message: turn.payload.message,
              feedback: turn.feedback,
              ...(sent.has(turn.id) ? { sent: sent.get(turn.id) } : {}),
              scope: turn.payload.scope,
              state:
                turn.state === "completed" && !answer
                  ? "unavailable"
                  : turn.state,
              answer: answer && visibleAnswer(answer),
            });
          }
          if (!(await accessUnchanged(store, fresh, access)))
            for (const turn of turns)
              if (turn.answer) {
                turn.answer = null;
                turn.state = "unavailable";
              }
          return { ...detail, turns, previous };
        }
        if (method === "PATCH" && !route[2]) {
          const flag = (field: string) => {
            const value = body[field];
            if (value !== undefined && typeof value !== "boolean")
              throw new IdentityError(400);
            return value ?? null;
          };
          const classification = body.classification;
          if (
            classification !== undefined &&
            classification !== "internal" &&
            classification !== "restricted" &&
            classification !== "confidential"
          )
            throw new IdentityError(400);
          return (
            await sql`update km.conversations set title=coalesce(${body.title === undefined ? null : string(body.title, 120)},title),
            classification=coalesce(${classification ?? null},classification),favorite=coalesce(${flag("favorite")},favorite),archived=coalesce(${flag("archived")},archived),updated_at=clock_timestamp()
            where id=${conversation} and deleted_at is null returning id,title,favorite,archived`.execute(
              store.tx,
            )
          ).rows[0];
        }
        if (method === "DELETE" && !route[2]) {
          await sql`update km.conversations set deleted_at=clock_timestamp() where id=${conversation} and deleted_at is null`.execute(
            store.tx,
          );
          await sql`update km.conversation_turns set state='cancelled',fence=null where conversation_id=${conversation} and state in ('queued','running')`.execute(
            store.tx,
          );
          await sql`delete from km.conversation_exports where conversation_id=${conversation}`.execute(
            store.tx,
          );
          await sql`delete from km.conversation_attachments where conversation_id=${conversation}`.execute(
            store.tx,
          );
          return { deleted: true };
        }
        if (method === "POST" && route[2] === "turns") {
          await refusePausedAi(store);
          const requestId = id(key);
          const scope = body.scope == null ? null : id(body.scope);
          const mode = body.mode ?? "hybrid";
          if (mode !== "hybrid" && mode !== "lexical" && mode !== "semantic")
            throw new IdentityError(400);
          const supplied = body.attachmentIds ?? [];
          if (!Array.isArray(supplied) || supplied.length > 3)
            throw new IdentityError(400);
          const answerMode = body.answerMode ?? "corporate";
          if (answerMode !== "corporate" && answerMode !== "general")
            throw new IdentityError(400);
          if (
            answerMode === "general" &&
            (supplied.length || body.modelRevision)
          )
            throw new IdentityError(400);
          const payload: Payload = {
            message: string(body.message, 1000),
            answerMode,
            scope,
            mode,
            modelRevision:
              body.modelRevision == null ? null : id(body.modelRevision),
            branchFrom: body.branchFrom == null ? null : id(body.branchFrom),
            attachmentIds: [...new Set(supplied.map(id))],
          };
          const hash = createHash("sha256")
            .update(JSON.stringify(payload))
            .digest("hex");
          const turnId = randomUUID();
          if (scope && !(await store.can("knowledge.query", scope)))
            throw new IdentityError(404);
          if (
            payload.branchFrom &&
            (await this.turn(store, payload.branchFrom)).conversation_id !==
              conversation
          )
            throw new IdentityError(404);
          if (payload.attachmentIds.length)
            await this.attachments(store, conversation, payload.attachmentIds);
          await sql`insert into km.conversation_turns (tenant_id,id,conversation_id,parent_id,request_id,request_hash,payload)
            values(${store.tenant},${turnId},${conversation},${payload.branchFrom},${requestId},${hash},${JSON.stringify(payload)}::jsonb)
            on conflict(tenant_id,conversation_id,request_id) do nothing`.execute(
            store.tx,
          );
          const record = (
            await sql<{ id: string; state: TurnState; request_hash: string }>`
            select id,state,request_hash from km.conversation_turns where conversation_id=${conversation} and request_id=${requestId}
          `.execute(store.tx)
          ).rows[0];
          if (!record || record.request_hash !== hash)
            throw new IdentityError(409);
          await sql`update km.conversations set updated_at=clock_timestamp() where id=${conversation}`.execute(
            store.tx,
          );
          return { turnId: record.id, state: record.state };
        }
        if (route[2] === "shares" || route[2] === "exports")
          return this.distribute(
            store,
            conversation,
            route[2],
            method,
            body,
            fresh,
          );
        if (method === "POST" && route[2] === "attachments")
          return this.upload(store, conversation, body);
      }
      const delivery = /^\/v1\/(shares|conversation-exports)\/([^/]+)$/.exec(
        path,
      );
      if (delivery) {
        const key = id(delivery[2]);
        if (method === "DELETE" && delivery[1] === "shares") {
          const result =
            await sql`update km.conversation_shares sh set revoked_at=coalesce(revoked_at,clock_timestamp())
            where sh.id=${key} and exists (select from km.conversations c
              where (c.tenant_id,c.id)=(sh.tenant_id,sh.conversation_id) and c.owner_id=${store.member}) returning id`.execute(
              store.tx,
            );
          if (!result.rows.length) throw new IdentityError(404);
          return { revoked: true };
        }
        if (method === "GET" && delivery[1] === "conversation-exports") {
          const job = await this.exportJob(store, key);
          if (job.state !== "ready" || !job.ciphertext)
            return { jobId: key, state: job.state };
          const epoch = await this.epoch(store);
          await this.distributableTurns(
            store,
            job.conversation_id,
            fresh,
            job.created_at,
          );
          const data = await unseal(
            job.ciphertext,
            "chat-export:" + store.tenant + ":" + job.id,
          );
          if (!epoch || epoch !== (await this.epoch(store)))
            throw new IdentityError(404);
          await this.internalTitle(store, job.conversation_id);
          return {
            state: "ready",
            filename: job.format === "pdf" ? "conversa.pdf" : "conversa.md",
            data,
          };
        }
      }
      const action =
        /^\/v1\/turns\/([^/]+)\/(generation|feedback|draft-proposals)$/.exec(
          path,
        );
      if (action) {
        const key = id(action[1]);
        const record = await this.turn(store, key);
        if (method === "POST" && action[2] === "draft-proposals")
          return this.proposeDraft(store, record, body, fresh);
        if (method === "DELETE" && action[2] === "generation") {
          await sql`update km.conversation_turns set state='cancelled',fence=null where id=${key} and state in ('queued','running')`.execute(
            store.tx,
          );
          return { state: (await this.turn(store, key)).state };
        }
        if (method === "POST" && action[2] === "feedback") {
          if (body.value !== "helpful" && body.value !== "unhelpful")
            throw new IdentityError(400);
          await this.feedback(store, record, body.value);
          return { feedback: body.value };
        }
      }
      throw new IdentityError(404);
    });
    if (
      result &&
      typeof result === "object" &&
      "turnId" in result &&
      typeof result.turnId === "string"
    )
      void this.generate(auth, result.turnId).catch(() => {});
    if (
      result &&
      typeof result === "object" &&
      "jobId" in result &&
      "state" in result &&
      typeof result.jobId === "string" &&
      (result.state === "accepted" || result.state === "running")
    )
      void this.renderExport(auth, result.jobId).catch(() => {});
    return result;
  }

  private async exportJob(store: EditorStore, key: string) {
    const job = (
      await sql<ExportJob>`select id,conversation_id,format,created_at,state,ciphertext from km.conversation_exports
      where id=${key} and requester_id=${store.member} and created_at>clock_timestamp()-interval '1 hour'`.execute(
        store.tx,
      )
    ).rows[0];
    if (!job) throw new IdentityError(404);
    await this.owner(store, job.conversation_id);
    await this.internalTitle(store, job.conversation_id);
    return job;
  }

  private async renderExport(auth: unknown, key: string) {
    const fence = randomUUID();
    const claimed = await this.withStore(auth, async (store) => {
      await this.exportJob(store, key);
      const updated =
        await sql`update km.conversation_exports set state='running',fence=${fence},lease_until=clock_timestamp()+interval '30 seconds'
        where id=${key} and (state='accepted' or (state='running' and lease_until<clock_timestamp())) returning id`.execute(
          store.tx,
        );
      return updated.rows.length > 0;
    });
    if (!claimed) return;
    try {
      await this.withStore(auth, async (store, fresh) => {
        const job = await this.exportJob(store, key);
        const epoch = await this.epoch(store);
        const turns = await this.distributableTurns(
          store,
          job.conversation_id,
          fresh,
          job.created_at,
        );
        const safe = (value: string) =>
          value.replace(/[^\p{L}\p{N} .,!?;:\-\n]/gu, " ");
        const markdown = [
          "# " + safe(await this.internalTitle(store, job.conversation_id)),
          ...turns.map((turn) =>
            [
              "## Pergunta",
              safe(turn.payload.message),
              "## Resposta",
              ...(turn.result?.answer ?? []).map(
                (line) =>
                  (line.at ? safe(line.at.slice(0, 10)) + ": " : "") +
                  safe(line.text) +
                  " [" +
                  line.citation +
                  "]",
              ),
              ...(turn.result?.citations ?? []).map(
                (citation, i) => "[" + (i + 1) + "] " + citation.href,
              ),
            ].join("\n\n"),
          ),
        ].join("\n\n");
        const bytes =
          job.format === "pdf"
            ? Buffer.from((await pdf(markdown)).bytes)
            : Buffer.from(markdown);
        const ciphertext = await seal(
          bytes.toString("base64"),
          "chat-export:" + store.tenant + ":" + job.id,
        );
        if (!epoch || epoch !== (await this.epoch(store)) || !(await fresh()))
          throw new IdentityError(404);
        await this.internalTitle(store, job.conversation_id);
        await sql`update km.conversation_exports set state='ready',ciphertext=${ciphertext},fence=null
          where id=${key} and state='running' and fence=${fence}`.execute(
          store.tx,
        );
      });
    } catch {
      await this.withStore(auth, async (store) => {
        await this.owner(
          store,
          (await this.exportJob(store, key)).conversation_id,
        );
        await sql`update km.conversation_exports set state='error',fence=null
          where id=${key} and state='running' and fence=${fence}`.execute(
          store.tx,
        );
      });
    }
  }

  private async generate(auth: unknown, key: string) {
    const fence = randomUUID();
    const claimed = await this.withStore(auth, async (store) => {
      await this.turn(store, key);
      return (
        await sql`update km.conversation_turns set state='running',fence=${fence},
        lease_until=clock_timestamp()+interval '30 seconds' where id=${key}
        and (state='queued' or (state='running' and lease_until<clock_timestamp())) returning id`.execute(
          store.tx,
        )
      ).rows.length;
    });
    if (!claimed) return;
    // A local model can take longer than the lease. Renewing it keeps other
    // replicas from starting over and still frees the turn if this one stops.
    const lease = setInterval(() => {
      void this.withStore(auth, async (store) => {
        await sql`update km.conversation_turns set lease_until=clock_timestamp()+interval '30 seconds'
          where id=${key} and fence=${fence} and state='running'`.execute(
          store.tx,
        );
      }).catch(() => {});
    }, 10000);
    const answer = () =>
      this.withStore(auth, async (store, fresh) => {
        const row = await this.turn(store, key);
        const labels = (
          await sql<{
            classification: string;
          }>`select classification from km.conversations where id=${row.conversation_id} and deleted_at is null`.execute(
            store.tx,
          )
        ).rows[0];
        if (!labels) return;
        const live = async () => {
          if (!(await fresh())) return false;
          return (
            (
              await sql`select 1 from km.conversation_turns t
            join km.conversations c on (c.tenant_id,c.id)=(t.tenant_id,t.conversation_id)
            where t.id=${key} and t.fence=${fence} and t.state='running' and c.deleted_at is null and c.classification=${labels.classification}`.execute(
                store.tx,
              )
            ).rows.length === 1
          );
        };
        if (!(await live())) return;
        const attachmentText = row.payload.attachmentIds.length
          ? await this.attachments(
              store,
              row.conversation_id,
              row.payload.attachmentIds,
            )
          : "";
        const parent = row.parent_id
          ? await this.turn(store, row.parent_id)
          : null;
        const context =
          parent &&
          parent.payload.scope === row.payload.scope &&
          (await this.authorizedAnswer(store, parent, fresh))
            ? parent.payload.message.slice(0, 300)
            : "";
        const corporate = async () =>
          (await knowledge(
            store,
            "POST",
            "/v1/knowledge/answers",
            {
              ...row.payload,
              question: row.payload.message,
            },
            new URLSearchParams(),
            live,
            modelBudget(this.sessions.dependencies, store.tenant),
            attachmentText,
            labels.classification === "internal",
            context,
            "web",
            undefined,
            true,
          )) as Answer;
        const result =
          row.payload.answerMode === "general"
            ? await (async (): Promise<Answer> => {
                const general = (await knowledge(
                  store,
                  "POST",
                  "/v1/knowledge/general",
                  {
                    scope: row.payload.scope,
                    question: row.payload.message,
                  },
                  new URLSearchParams(),
                  live,
                  modelBudget(this.sessions.dependencies, store.tenant),
                  "",
                  true,
                  "",
                  "web",
                  undefined,
                  true,
                )) as { text: string };
                return {
                  state: "general",
                  answer: [{ text: general.text, citation: 0 }],
                  citations: [],
                };
              })()
            : await corporate();
        if (!(await live())) return;
        if (row.payload.attachmentIds.length)
          await this.attachments(
            store,
            row.conversation_id,
            row.payload.attachmentIds,
          );
        await sql`update km.conversation_turns set state='completed',result=${JSON.stringify(result)}::jsonb,fence=null
          where id=${key} and fence=${fence} and state='running'`.execute(
          store.tx,
        );
      });
    try {
      await answer().catch((error) => {
        // A step-up that expires during a slow answer changes the principal, so
        // the attempt is discarded. A new one authorizes everything again, and a
        // revoked session is refused right away.
        if (error instanceof IdentityError && error.status === 401)
          return answer();
        throw error;
      });
    } catch (error) {
      // The cause is logged without the question, the answer or any message.
      console.error(
        JSON.stringify({
          service: "api",
          event: "chat_turn_failed",
          reason: error instanceof Error ? error.name : "unknown",
          status: error instanceof IdentityError ? error.status : null,
        }),
      );
      await this.withStore(auth, async (store) => {
        await this.turn(store, key);
        await sql`update km.conversation_turns set state='error',fence=null where id=${key} and fence=${fence} and state='running'`.execute(
          store.tx,
        );
      });
    } finally {
      clearInterval(lease);
    }
  }

  async stream(
    auth: unknown,
    key: string,
    cursor: unknown,
    response: ServerResponse,
  ) {
    const turn = id(key);
    if (
      cursor !== undefined &&
      (typeof cursor !== "string" || !/^\d{1,8}$/.test(cursor))
    )
      throw new IdentityError(400);
    let seq = Number(cursor ?? 0);
    await this.withStore(auth, (store) => this.turn(store, turn));
    void this.generate(auth, turn).catch(() => {});
    response.writeHead(200, {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "X-Accel-Buffering": "no",
    });
    response.flushHeaders();
    for (let attempt = 0; attempt < 32 && !response.destroyed; attempt++) {
      try {
        const snapshot = await this.withStore(auth, async (store, fresh) => {
          const current = await this.turn(store, turn);
          const answer =
            current.state === "completed"
              ? await this.authorizedAnswer(store, current, fresh, {
                  pages: new Map(),
                })
              : null;
          return { state: current.state, answer };
        });
        if (snapshot.state === "completed" && !snapshot.answer) {
          response.write("event: revoked\ndata: {}\n\n");
          break;
        }
        const events = turnEvents(turn, snapshot.state, snapshot.answer);
        const event = events.find((entry) => entry.seq > seq);
        if (event) {
          response.write(
            "id: " + event.seq + "\ndata: " + JSON.stringify(event) + "\n\n",
          );
          seq = event.seq;
          if (seq < events.length) continue;
        }
        if (["completed", "cancelled", "error"].includes(snapshot.state)) break;
        await pause(330);
      } catch {
        if (!response.destroyed) response.write("event: revoked\ndata: {}\n\n");
        break;
      }
    }
    response.end();
  }

  private async internalTitle(store: EditorStore, conversation: string) {
    const { rows } = await sql<{
      title: string;
    }>`select title from km.conversations where id=${conversation}
      and classification='internal' and deleted_at is null`.execute(store.tx);
    if (!rows[0]) throw new IdentityError(404);
    return rows[0].title;
  }

  private async mayDistribute(
    store: EditorStore,
    turn: Turn,
    fresh: AuthCheck,
  ) {
    if (
      turn.payload.attachmentIds.length ||
      !(await this.authorizedAnswer(store, turn, fresh))
    )
      return false;
    for (const citation of turn.result ? answerSources(turn.result) : []) {
      if (
        !(await assess(store.tx, store.tenant, store.actor, {
          action: "content.read",
          resource: citation.pageId,
          channel: "web",
          purpose: "default",
          external: true,
        }))
      )
        return false;
    }
    return fresh();
  }

  private async distributableTurns(
    store: EditorStore,
    conversation: string,
    fresh: AuthCheck,
    until: string | Date | null = null,
  ) {
    const { rows } =
      await sql<Turn>`select * from km.conversation_turns where conversation_id=${conversation}
      and (${until}::timestamptz is null or created_at<=${until}) order by created_at,id limit 201`.execute(
        store.tx,
      );
    if (rows.length > 200) throw new IdentityError(409);
    for (const turn of rows)
      if (!(await this.mayDistribute(store, turn, fresh)))
        throw new IdentityError(404);
    return rows;
  }

  private async shared(
    store: EditorStore,
    conversation: string,
    fresh: AuthCheck,
  ) {
    const grant = async () =>
      (
        await sql<{
          id: string;
          created_at: Date;
        }>`select id,created_at from km.conversation_shares
      where conversation_id=${conversation} and recipient_id=${store.member} and revoked_at is null
      order by created_at desc,id limit 1`.execute(store.tx)
      ).rows[0];
    const share = await grant();
    if (!share) throw new IdentityError(404);
    const title = await this.internalTitle(store, conversation);
    const rows = await this.distributableTurns(
      store,
      conversation,
      fresh,
      share.created_at,
    );
    const latest = await grant();
    if (!latest || latest.id !== share.id) throw new IdentityError(404);
    await this.internalTitle(store, conversation);
    return {
      id: conversation,
      title,
      shared: true,
      turns: rows.map((turn) => ({
        id: turn.id,
        parentId: turn.parent_id,
        message: turn.payload.message,
        state: turn.state,
        answer: turn.result && visibleAnswer(turn.result),
      })),
    };
  }

  private async distribute(
    store: EditorStore,
    conversation: string,
    action: string,
    method: string,
    body: Record<string, unknown>,
    fresh: AuthCheck,
  ) {
    if (method === "GET" && action === "shares")
      return (
        await sql`select id,recipient_id from km.conversation_shares
      where conversation_id=${conversation} and revoked_at is null order by id`.execute(
          store.tx,
        )
      ).rows;
    if (method !== "POST") throw new IdentityError(404);
    await this.internalTitle(store, conversation);
    if (action === "shares") {
      const recipient = id(body.recipientId);
      await this.distributableTurns(store, conversation, fresh);
      const { rows } =
        await sql`insert into km.conversation_shares (tenant_id,id,conversation_id,recipient_id)
        select ${store.tenant},${randomUUID()},${conversation},id from km.memberships
        where id=${recipient} and id<>${store.member} and state='active'
        returning id,recipient_id`.execute(store.tx);
      if (!rows.length) throw new IdentityError(404);
      return rows[0];
    }
    const format = body.format;
    if (format !== "markdown" && format !== "pdf") throw new IdentityError(400);
    const jobId = randomUUID();
    await sql`delete from km.conversation_exports where created_at<clock_timestamp()-interval '1 hour'`.execute(
      store.tx,
    );
    await sql`insert into km.conversation_exports (tenant_id,id,conversation_id,requester_id,format)
      values(${store.tenant},${jobId},${conversation},${store.member},${format})`.execute(
      store.tx,
    );
    return { jobId, state: "accepted" };
  }

  private async proposeDraft(
    store: EditorStore,
    turn: Turn,
    body: Record<string, unknown>,
    fresh: AuthCheck,
  ) {
    if (turn.payload.attachmentIds.length) throw new IdentityError(409);
    const answer = await this.authorizedAnswer(store, turn, fresh);
    if (!answer?.answer.length || !answer.citations.length)
      throw new IdentityError(404);
    const source = answer.citations[0]!.pageId;
    // Written text may reflect anything the model read. The draft inherits the
    // access of one page, so it keeps that text only when nothing else was
    // read. Otherwise it carries the literal quotes of the cited page.
    const single = answerSources(answer).every(
      ({ pageId }) => pageId === source,
    );
    const lines =
      // Loose excerpts are already literal.
      single || answer.state === "partial"
        ? answer.answer.map(({ text, citation }) => ({ text, citation }))
        : answer.citations.flatMap(({ quotes, excerpt }, index) =>
            (quotes ?? (answer.state === "history" ? [excerpt] : [])).map(
              (text) => ({ text, citation: index + 1 }),
            ),
          );
    const content =
      lines.map((line) => line.text + " [" + line.citation + "]").join("\n\n") +
      "\n\n" +
      answer.citations
        .map((citation, i) => "[" + (i + 1) + "] " + citation.href)
        .join("\n");
    if (body.confirm !== true) return { content, classification: "restricted" };
    // Moving the draft elsewhere requires the normal Wiki review and ACL workflow.
    if (!answer.citations.every((citation) => citation.pageId === source))
      throw new IdentityError(409);
    const { rows } = await sql<{
      space_id: string;
      source_id: string | null;
      restricted: boolean;
    }>`select space_id,source_id,exists(select from km.identity_grants g
        where (g.tenant_id,g.resource_id)=(p.tenant_id,p.id)) restricted
      from km.wiki_pages p where id=${source} and deleted_batch is null`.execute(
      store.tx,
    );
    if (!rows[0] || !(await this.authorizedAnswer(store, turn, fresh)))
      throw new IdentityError(404);
    // A source document has no pages below it, so its draft goes to the space.
    // That would drop the rules of a document that has its own.
    if (rows[0].source_id && rows[0].restricted) throw new IdentityError(409);
    const wiki = new Wiki(store.tx, store.tenant, store.actor);
    return wiki.dispatch(
      "POST",
      "/v1/wiki/pages",
      {
        ...(rows[0].source_id ? {} : { parentId: source }),
        spaceId: rows[0].space_id,
        title: string(body.title, 120),
        classification: "restricted",
        content,
      },
      new URLSearchParams(),
    );
  }

  private async upload(
    store: EditorStore,
    conversation: string,
    body: Record<string, unknown>,
    allowImages = false,
  ) {
    const started = performance.now();
    const { attachmentInput, scanAttachment } =
      await import("../wiki/attachments.js");
    const { filename, type, bytes } = attachmentInput(body);
    const format =
      type === "application/pdf"
        ? "pdf"
        : type ===
            "application/vnd.openxmlformats-officedocument.wordprocessingml.document"
          ? "word"
          : null;
    const image =
      allowImages && ["image/png", "image/jpeg", "image/webp"].includes(type);
    const voice = allowImages && ["audio/wav", "audio/ogg"].includes(type);
    if (
      (!format &&
        !image &&
        !voice &&
        !["text/plain", "text/markdown", "text/csv"].includes(type)) ||
      bytes.length > (voice ? 1024 * 1024 : 48000)
    )
      throw new IdentityError(400);
    if ((await scanAttachment(bytes)) !== "clean") throw new IdentityError(409);
    const media =
      image || voice
        ? await this.mediaText(bytes, voice ? "transcribe" : "channel-image")
        : null;
    const measured =
      allowImages && format === "pdf" ? await measuredPdf(bytes) : null;
    const content =
      media?.text ??
      measured?.text ??
      (format
        ? (
            await importItem(format, {
              title: filename.slice(0, 160),
              data: bytes.toString("base64"),
            })
          ).content
        : bytes.toString("utf8"));
    if (!content.trim()) throw new IdentityError(400);
    const key = randomUUID();
    await sql`delete from km.conversation_attachments where expires_at<=clock_timestamp()`.execute(
      store.tx,
    );
    await sql`insert into km.conversation_attachments (tenant_id,id,conversation_id,filename,content_type,text_content)
      values(${store.tenant},${key},${conversation},${filename},${type},${content.slice(0, 48000)})`.execute(
      store.tx,
    );
    if (allowImages) {
      await sql`insert into km.channel_media_usage
        (tenant_id,attachment_id,operation,input_bytes,output_bytes,duration_ms,units,unit_type)
        values(${store.tenant},${key},${media?.operation ?? "document"},${bytes.length},
        ${Buffer.byteLength(content.slice(0, 48000))},${Math.round(performance.now() - started)},
        ${media?.units ?? measured?.pages ?? 1},${media?.operation === "transcription" ? "milliseconds_audio" : media ? "images" : measured ? "pages" : "files"})`.execute(
        store.tx,
      );
    }
    return { id: key, filename };
  }

  private async mediaText(
    bytes: Buffer,
    operation: "transcribe" | "channel-image",
  ) {
    const result = JSON.parse(
      (await nativeExtract(bytes, operation)).toString("utf8"),
    ) as { text?: unknown; operation?: unknown; units?: unknown };
    const allowed =
      operation === "transcribe" ? ["transcription"] : ["ocr", "vision"];
    if (
      typeof result?.text !== "string" ||
      typeof result.operation !== "string" ||
      !allowed.includes(result.operation) ||
      typeof result.units !== "number" ||
      !Number.isInteger(result.units) ||
      result.units < 1 ||
      (operation === "transcribe" ? result.units > 120000 : result.units !== 1)
    )
      throw new IdentityError(502);
    return {
      text: result.text,
      operation: result.operation,
      units: result.units,
    };
  }

  private async attachments(
    store: EditorStore,
    conversation: string,
    ids: string[],
  ) {
    const { rows } = await sql<{
      text_content: string;
    }>`select text_content from km.conversation_attachments
      where conversation_id=${conversation} and id=any(${ids}::uuid[]) and expires_at>clock_timestamp() order by id`.execute(
      store.tx,
    );
    if (rows.length !== ids.length) throw new IdentityError(404);
    return rows
      .map(({ text_content }) => text_content)
      .join("\n")
      .slice(0, 1800);
  }
}
