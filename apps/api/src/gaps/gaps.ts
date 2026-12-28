import { randomUUID } from "node:crypto";
import { sql } from "@km/foundation";
import { recordNotification } from "../channels/notifications.js";
import { Lifecycle } from "../editor/lifecycle.js";
import { EditorStore } from "../editor/store.js";
import {
  localMember,
  requireEnrollment,
  type Action,
} from "../identity/policy.js";
import { IdentityError, id, string } from "../identity/security.js";
import { audit, type Sessions } from "../identity/sessions.js";
import { nearestDocuments } from "../knowledge/retrieval.js";
import { Wiki } from "../wiki/wiki.js";
import { askers } from "./announce.js";
import { findSimilar, meaning } from "./grouping.js";
import { gapState, waiting, type GapState } from "./state.js";

const missing = () => new IdentityError(404);
const conflict = () => new IdentityError(409);
const text = (value: unknown, max: number) =>
  string(
    typeof value === "string"
      ? value.toWellFormed().replaceAll("\0", "").trim()
      : value,
    max,
  );
const longestQuestion = 500;
const scanned = 200;

type Gap = {
  id: string;
  space_id: string;
  page_id: string | null;
  assignee_id: string | null;
  answered_by: string | null;
  state: GapState;
};
type Fresh = () => Promise<boolean>;

// Who asked only learns whether there is an answer. The steps in between would
// tell that somebody else had already asked the same.
const shownState = sql<GapState>`case when ${gapState} in ('review','returned') then 'open' else ${gapState} end`;

// What happened to each question sent from these turns, for their owner.
export async function sentQuestions(store: EditorStore, turns: string[]) {
  const { rows } = await sql<{
    turn_id: string;
    state: GapState;
  }>`select q.turn_id,${shownState} state from km.knowledge_gap_questions q
    join km.knowledge_gaps g on (g.tenant_id,g.id)=(q.tenant_id,q.gap_id)
    where q.tenant_id=${store.tenant} and q.member_id=${store.member} and q.turn_id=any(${turns}::uuid[])`.execute(
    store.tx,
  );
  return new Map(rows.map(({ turn_id, state }) => [turn_id, state]));
}

export class Gaps {
  constructor(private readonly sessions: Sessions) {}

  async dispatch(
    auth: unknown,
    method: string,
    path: string,
    body: Record<string, unknown>,
    query: URLSearchParams,
  ) {
    const within = <T>(
      reading: boolean,
      work: (store: EditorStore, member: string, fresh: Fresh) => Promise<T>,
    ) =>
      this.sessions.withActor(
        auth,
        (tx, tenant, actor, fresh) => {
          localMember(actor);
          requireEnrollment(actor);
          const store = new EditorStore(tx, tenant, actor);
          return work(store, store.member!, fresh);
        },
        true,
        false,
        reading,
      );
    if (method === "POST" && path === "/v1/gaps") {
      // The model is slow, so it runs before anything is locked. Everything is
      // authorized again when the question is recorded.
      const prepared = await within(true, (store, member, fresh) =>
        this.prepare(store, member, body, fresh),
      );
      return "state" in prepared
        ? prepared
        : within(false, (store, member) =>
            this.record(store, member, prepared),
          );
    }
    if (method === "GET")
      return within(true, async (store, member, fresh) => {
        if (path === "/v1/gaps") return this.overview(store, member);
        if (path === "/v1/gaps/destination")
          return this.destination(store, id(query.get("turn")), fresh);
        const people = /^\/v1\/gaps\/([^/]+)\/people$/.exec(path);
        if (!people) throw missing();
        const gap = await this.answerable(store, id(people[1]));
        return {
          people: await this.people(store, ["content.edit"], gap.space_id, {
            most: 50,
          }),
        };
      });
    return within(false, async (store, member) => {
      const own = /^\/v1\/gaps\/questions\/([^/]+)$/.exec(path);
      const route =
        /^\/v1\/gaps\/([^/]+)(?:\/(answer|decision|dismissal|merge|split))?$/.exec(
          path,
        );
      if (!own && !route) throw missing();
      // Changes to questions and to their documents happen one at a time.
      await store.lock();
      if (own && method === "DELETE")
        return this.takeBack(store, member, id(own[1]));
      if (!route) throw missing();
      const key = id(route[1]);
      switch (`${method} ${route[2] ?? ""}`) {
        case "PATCH ":
          return this.forward(store, key, body);
        case "POST answer":
          return this.answer(store, member, key, body);
        case "POST decision":
          return this.decide(store, member, key, body);
        case "POST dismissal":
          return this.dismiss(store, key, body);
        case "POST merge":
          return this.merge(store, key, body);
        case "POST split":
          return this.split(store, key, body);
      }
      throw missing();
    });
  }

  private log(
    store: EditorStore,
    event: string,
    resource: string,
    actor = store.member,
  ) {
    return audit(
      store.tx,
      store.tenant,
      actor,
      "knowledge.gap." + event,
      "success",
      resource,
    );
  }

  private async turn(store: EditorStore, key: string) {
    const turn = (
      await sql<{
        message: string;
        scope: string | null;
      }>`select t.payload->>'message' message,t.payload->>'scope' scope
      from km.conversation_turns t join km.conversations c on (c.tenant_id,c.id)=(t.tenant_id,t.conversation_id)
      where t.tenant_id=${store.tenant} and t.id=${key} and c.owner_id=${store.member} and c.deleted_at is null
        and t.state='completed' and (t.result->>'state'='abstained' or t.feedback='unhelpful')`.execute(
        store.tx,
      )
    ).rows[0];
    if (!turn) throw missing();
    return turn;
  }

  private async asksIn(store: EditorStore, space: string) {
    return (
      (await store.can("knowledge.query", space)) &&
      (await store.can("content.read", space)) &&
      (
        await sql`select from km.wiki_spaces where tenant_id=${store.tenant} and id=${space}
          and deleted_batch is null`.execute(store.tx)
      ).rows.length > 0
    );
  }

  // Where the question would go. The person confirms it before sending.
  private async destination(store: EditorStore, key: string, fresh: Fresh) {
    const { message, scope } = await this.turn(store, key);
    const { rows } = await sql<{
      id: string;
    }>`select id from km.wiki_spaces where tenant_id=${store.tenant}
      and deleted_batch is null order by id`.execute(store.tx);
    const allowed = [];
    for (const { id: space } of rows)
      if (await this.asksIn(store, space)) allowed.push(space);
    const spaces = (
      await sql<{
        id: string;
        title: string;
      }>`select id,title from km.wiki_spaces where tenant_id=${store.tenant}
        and id=any(${allowed}::uuid[]) order by lower(title),id`.execute(
        store.tx,
      )
    ).rows;
    let suggested = scope;
    if (!suggested && spaces.length > 1) {
      const [page] = await nearestDocuments(store, fresh, message, null).catch(
        () => [],
      );
      if (page)
        suggested =
          (
            await sql<{
              space_id: string;
            }>`select space_id from km.wiki_pages where tenant_id=${store.tenant} and id=${page}`.execute(
              store.tx,
            )
          ).rows[0]?.space_id ?? null;
    }
    return {
      question: message.slice(0, longestQuestion),
      spaces,
      spaceId:
        spaces.find(({ id }) => id === suggested)?.id ?? spaces[0]?.id ?? null,
    };
  }

  // People who may do it, those who know the subject first.
  private async people(
    store: EditorStore,
    actions: Action[],
    resource: string,
    {
      most,
      first = [],
      except,
    }: { most: number; first?: string[]; except?: string },
  ) {
    const { rows } = await sql<{
      id: string;
      name: string;
    }>`select m.id,m.name from km.memberships m
      left join (select p.published_by,count(*) published from km.editor_publications p
        join km.wiki_pages w on (w.tenant_id,w.id)=(p.tenant_id,p.page_id)
        where p.tenant_id=${store.tenant} and ${resource}::uuid in (w.space_id,w.id) group by 1) done
        on done.published_by=m.id
      where m.tenant_id=${store.tenant} and m.state='active' and m.id is distinct from ${except ?? null}::uuid
      order by array_position(${first}::uuid[],m.id) nulls last,published desc nulls last,lower(m.name),m.id
      limit ${scanned}`.execute(store.tx);
    const found = [];
    for (const person of rows) {
      if (found.length === most) break;
      if (
        await store.memberCan(person.id, ["content.read", ...actions], resource)
      )
        found.push(person);
    }
    return found;
  }

  // Owner, publisher and author of the documents closest to the question.
  private async experts(store: EditorStore, pages: string[]) {
    const { rows } = await sql<{ member: string }>`select who.member
      from unnest(${pages}::uuid[]) with ordinality near(page,place)
      join km.wiki_pages w on w.tenant_id=${store.tenant} and w.id=near.page
      left join km.editor_publications p on (p.tenant_id,p.page_id)=(w.tenant_id,w.id) and p.withdrawn_at is null
      cross join lateral (values (w.owner_id,1),(p.published_by,2),(w.author_id,3)) who(member,part)
      where who.member is not null order by near.place,who.part`.execute(
      store.tx,
    );
    return [...new Set(rows.map(({ member }) => member))];
  }

  private async prepare(
    store: EditorStore,
    member: string,
    body: Record<string, unknown>,
    fresh: Fresh,
  ) {
    const turn = id(body.turnId);
    const space = id(body.spaceId);
    const question = text(body.question, longestQuestion);
    await this.sessions.limit(store.tenant, "gap:" + member, 20);
    await this.turn(store, turn);
    if (!(await this.asksIn(store, space))) throw missing();
    const already = (await sentQuestions(store, [turn])).get(turn);
    if (already) return { state: already };
    const allowed = async () =>
      (await fresh()) && (await store.can("knowledge.query", space));
    const known = await meaning(store, question);
    const similar = await findSimilar(store, allowed, space, question, known);
    const near = similar
      ? []
      : await nearestDocuments(store, fresh, question, space).catch(() => []);
    return { turn, space, question, known, similar, near };
  }

  private async record(
    store: EditorStore,
    member: string,
    {
      turn,
      space,
      question,
      known,
      similar,
      near,
    }: Exclude<Awaited<ReturnType<Gaps["prepare"]>>, { state: GapState }>,
  ) {
    await store.lock();
    await this.turn(store, turn);
    if (!(await this.asksIn(store, space))) throw missing();
    // It may have been answered or joined to another one in the meantime.
    let gap =
      similar &&
      (
        await sql<{ id: string }>`select g.id from km.knowledge_gaps g
          where g.tenant_id=${store.tenant} and g.id=${similar} and g.space_id=${space} and ${waiting}`.execute(
          store.tx,
        )
      ).rows[0]?.id;
    if (!gap) {
      gap = randomUUID();
      // Without anybody else the question has no name on it, because the name
      // would be of who asked.
      const assignee =
        (
          await this.people(store, ["content.edit"], space, {
            most: 1,
            first: await this.experts(store, near),
            except: member,
          })
        )[0]?.id ?? null;
      await sql`insert into km.knowledge_gaps(tenant_id,id,space_id,assignee_id)
        values(${store.tenant},${gap},${space},${assignee})`.execute(store.tx);
      if (assignee) await this.assigned(store, gap, assignee, space);
    }
    const added =
      await sql`insert into km.knowledge_gap_questions(tenant_id,gap_id,member_id,turn_id,content,profile,embedding)
      values(${store.tenant},${gap},${member},${turn},${question},${known.profile},${known.vector}::public.vector)
      on conflict(tenant_id,turn_id) do nothing returning id`.execute(store.tx);
    if (!added.rows.length) throw conflict();
    // Whoever answers must not find out who asked, not even by the records.
    await this.log(store, "sent", space, null);
    return { state: "open" };
  }

  private assigned(
    store: EditorStore,
    gap: string,
    member: string,
    space: string,
  ) {
    return recordNotification(store.tx, store.tenant, member, {
      key: `gap-assigned:${gap}`,
      category: "gap",
      critical: false,
      resource: space,
    });
  }

  private async overview(store: EditorStore, member: string) {
    const mine = (
      await sql<{
        id: string;
        question: string;
        sentAt: Date;
        state: GapState;
        page: string | null;
        note: string | null;
        space: string;
      }>`select q.id,q.content question,q.created_at "sentAt",${shownState} state,g.page_id page,
        g.dismissed_note note,g.space_id space from km.knowledge_gap_questions q
        join km.knowledge_gaps g on (g.tenant_id,g.id)=(q.tenant_id,q.gap_id)
        where q.tenant_id=${store.tenant} and q.member_id=${member} order by q.created_at desc limit 50`.execute(
        store.tx,
      )
    ).rows;
    const sent = [];
    for (const { page, note, space, ...question } of mine)
      sent.push({
        ...question,
        ...(question.state === "answered" && page
          ? (await store.can("content.read", page))
            ? { pageId: page }
            : { hidden: true }
          : {}),
        ...(question.state === "dismissed" &&
        (await store.can("content.read", space))
          ? { note }
          : {}),
      });
    const { rows: spaces } = await sql<{
      id: string;
    }>`select distinct s.id from km.knowledge_gaps g
      join km.wiki_spaces s on (s.tenant_id,s.id)=(g.tenant_id,g.space_id) and s.deleted_batch is null
      where g.tenant_id=${store.tenant} and ${waiting}`.execute(store.tx);
    const answers = new Set<string>();
    const works = [];
    for (const { id: space } of spaces) {
      if (!(await store.can("content.read", space))) continue;
      const edits = await store.can("content.edit", space);
      if (edits) answers.add(space);
      if (edits || (await store.can("content.publish", space)))
        works.push(space);
    }
    const { rows } = await sql<
      Gap & {
        space: string;
        assignee: string | null;
        people: number;
        returned_note: string | null;
        questions: { id: string; content: string }[];
        title: string | null;
        content: string | null;
        revision: number | null;
      }
    >`select g.id,g.space_id,g.page_id,g.assignee_id,g.answered_by,g.returned_note,${gapState} state,
        s.title space,m.name assignee,asked.people,coalesce(asked.questions,'[]'::jsonb) questions,
        w.title,w.content,w.revision
      from km.knowledge_gaps g join km.wiki_spaces s on (s.tenant_id,s.id)=(g.tenant_id,g.space_id)
      left join km.memberships m on (m.tenant_id,m.id)=(g.tenant_id,g.assignee_id)
      left join km.wiki_pages w on (w.tenant_id,w.id)=(g.tenant_id,g.page_id) and w.deleted_batch is null
      cross join lateral (select count(distinct q.member_id)::int people,
        jsonb_agg(jsonb_build_object('id',q.id,'content',q.content) order by q.created_at,q.id) questions
        from km.knowledge_gap_questions q where (q.tenant_id,q.gap_id)=(g.tenant_id,g.id)) asked
      where g.tenant_id=${store.tenant} and g.space_id=any(${works}::uuid[]) and ${waiting}
      order by asked.people desc,g.created_at,g.id limit 100`.execute(store.tx);
    const queue = [];
    for (const row of rows) {
      const drafted = row.state !== "open";
      // Everybody took the question back.
      if (!drafted && !row.questions.length) continue;
      // The draft may be more restricted than its space.
      if (drafted && !(await store.can("content.read", row.page_id!))) continue;
      const mayAnswer = drafted
        ? answers.has(row.space_id) &&
          (await store.can("content.edit", row.page_id!))
        : answers.has(row.space_id);
      const decides =
        row.state === "review" &&
        (await store.can("content.publish", row.page_id!));
      // Who only publishes has nothing to do before there is a draft.
      if (!mayAnswer && !decides) continue;
      const blocked = decides && (await this.refusal(store, member, row));
      queue.push({
        id: row.id,
        state: row.state,
        question: row.questions[0]?.content ?? row.title,
        questions: row.questions,
        people: row.people,
        spaceId: row.space_id,
        space: row.space,
        assignee: row.assignee,
        assignedToMe: row.assignee_id === member,
        mayAnswer,
        mayDecide: decides && !blocked,
        ...(blocked ? { needsAnother: true } : {}),
        ...(drafted
          ? {
              draft: {
                pageId: row.page_id,
                title: row.title,
                content: row.content,
                revision: row.revision,
              },
              ...(row.state === "returned" ? { note: row.returned_note } : {}),
            }
          : {}),
      });
    }
    return { queue, sent };
  }

  private async approvalRequired(store: EditorStore, space: string) {
    return (
      (
        await sql<{
          approval_required: boolean;
        }>`select approval_required from km.editor_space_policy
          where tenant_id=${store.tenant} and space_id=${space}`.execute(
          store.tx,
        )
      ).rows[0]?.approval_required === true
    );
  }

  // In a space that requires approval, nobody approves a text they touched.
  private async refusal(
    store: EditorStore,
    member: string,
    gap: Pick<Gap, "page_id">,
  ) {
    const space = (
      await sql<{
        space_id: string;
      }>`select space_id from km.wiki_pages where tenant_id=${store.tenant}
        and id=${gap.page_id}`.execute(store.tx)
    ).rows[0]!.space_id;
    if (!(await this.approvalRequired(store, space))) return false;
    if (!(await store.can("content.approve", gap.page_id!))) return true;
    return (
      (
        await sql`select where exists(select from km.editor_versions where tenant_id=${store.tenant}
            and page_id=${gap.page_id} and actor_id=${member})
          or exists(select from km.knowledge_gaps where tenant_id=${store.tenant} and page_id=${gap.page_id}
            and (answered_by=${member} or ${member}::uuid=any(authors)))`.execute(
          store.tx,
        )
      ).rows.length > 0
    );
  }

  private async gap(store: EditorStore, key: string) {
    const gap = (
      await sql<Gap>`select g.id,g.space_id,g.page_id,g.assignee_id,g.answered_by,${gapState} state
        from km.knowledge_gaps g join km.wiki_spaces s on (s.tenant_id,s.id)=(g.tenant_id,g.space_id)
        where g.tenant_id=${store.tenant} and g.id=${key} and s.deleted_batch is null`.execute(
        store.tx,
      )
    ).rows[0];
    if (!gap || !(await store.can("content.read", gap.space_id)))
      throw missing();
    return gap;
  }

  private async answerable(store: EditorStore, key: string) {
    const gap = await this.gap(store, key);
    await store.require("content.edit", gap.space_id);
    return gap;
  }

  private async forward(
    store: EditorStore,
    key: string,
    body: Record<string, unknown>,
  ) {
    const gap = await this.answerable(store, key);
    if (gap.state !== "open") throw conflict();
    const member = id(body.assigneeId);
    if (
      !(await store.memberCan(
        member,
        ["content.read", "content.edit"],
        gap.space_id,
      ))
    )
      throw missing();
    await sql`update km.knowledge_gaps set assignee_id=${member} where tenant_id=${store.tenant} and id=${key}`.execute(
      store.tx,
    );
    if (member !== store.member)
      await this.assigned(store, key, member, gap.space_id);
    await this.log(store, "forwarded", gap.space_id);
    return { assigned: true };
  }

  // The answer becomes a draft of the Wiki, with its history and permissions.
  private async answer(
    store: EditorStore,
    member: string,
    key: string,
    body: Record<string, unknown>,
  ) {
    const gap = await this.answerable(store, key);
    const title = text(body.title, 160);
    const content = text(body.content, 20000);
    const wiki = new Wiki(store.tx, store.tenant, store.actor);
    let page = gap.page_id;
    let revision: number;
    if (gap.state === "open") {
      const created = (await wiki.dispatch(
        "POST",
        "/v1/wiki/pages",
        { spaceId: gap.space_id, title, content, ownerId: member },
        new URLSearchParams(),
      )) as { id: string; revision: number };
      page = created.id;
      revision = created.revision;
    } else if (gap.state === "review" || gap.state === "returned") {
      const updated = (await wiki.dispatch(
        "PATCH",
        "/v1/wiki/pages/" + page,
        { title, content, revision: body.revision },
        new URLSearchParams(),
      )) as { revision: number };
      revision = updated.revision;
    } else throw conflict();
    await sql`update km.knowledge_gaps set authors=case when page_id=${page} then authors else '{}' end,
      page_id=${page},answered_by=${member},assignee_id=${member},
      returned_note=null where tenant_id=${store.tenant} and id=${key}`.execute(
      store.tx,
    );
    const actions: Action[] = ["content.publish"];
    if (await this.approvalRequired(store, gap.space_id))
      actions.push("content.approve");
    for (const { id: approver } of await this.people(store, actions, page!, {
      most: 5,
      except: member,
    }))
      await recordNotification(store.tx, store.tenant, approver, {
        key: `gap-approval:${key}:${revision}`,
        category: "approval",
        critical: false,
        resource: page!,
      });
    await this.log(store, "drafted", page!);
    return { pageId: page, revision };
  }

  private async decide(
    store: EditorStore,
    member: string,
    key: string,
    body: Record<string, unknown>,
  ) {
    const gap = await this.gap(store, key);
    if (
      !(await store.can(
        "content.publish",
        gap.state === "open" ? gap.space_id : (gap.page_id ?? gap.space_id),
      ))
    )
      throw missing();
    if (gap.state !== "review") throw conflict();
    const page = await store.page(gap.page_id!);
    if (await this.refusal(store, member, gap))
      throw new IdentityError(403, "another_approver");
    // Decides only about the text that was on the screen.
    if (body.revision !== page.revision) throw conflict();
    if (body.approved === false) {
      const note = text(body.note, 500);
      await sql`update km.knowledge_gaps set returned_note=${note} where tenant_id=${store.tenant} and id=${key}`.execute(
        store.tx,
      );
      if (gap.answered_by && gap.answered_by !== member)
        await recordNotification(store.tx, store.tenant, gap.answered_by, {
          key: `gap-returned:${key}:${page.revision}`,
          category: "gap",
          critical: false,
          resource: page.id,
        });
      await this.log(store, "returned", page.id);
      return { state: "returned" };
    }
    if (body.approved !== true) throw new IdentityError(400);
    if (await this.approvalRequired(store, page.space_id)) {
      await store.saveVersion(page);
      await sql`insert into km.editor_reviews(tenant_id,page_id,id,revision,requested_by,reviewer_id,status,decided_by,decided_at)
        values(${store.tenant},${page.id},${randomUUID()},${page.revision},${gap.answered_by ?? member},${member},
        'approved',${member},now())`.execute(store.tx);
    }
    await new Lifecycle(store).dispatch(
      "POST",
      `/v1/editor/pages/${page.id}/publication`,
      { expectedRevision: page.revision },
    );
    await this.log(store, "approved", page.id);
    return { state: "answered" };
  }

  private async dismiss(
    store: EditorStore,
    key: string,
    body: Record<string, unknown>,
  ) {
    const gap = await this.answerable(store, key);
    if (gap.state !== "open") throw conflict();
    await sql`update km.knowledge_gaps set dismissed_at=clock_timestamp(),dismissed_note=${text(body.note, 500)}
      where tenant_id=${store.tenant} and id=${key}`.execute(store.tx);
    for (const asker of await askers(store.tx, store.tenant, key))
      if (asker !== store.member)
        await recordNotification(store.tx, store.tenant, asker, {
          key: "gap-dismissed:" + key,
          category: "gap",
          critical: false,
          resource: gap.space_id,
        });
    await this.log(store, "dismissed", gap.space_id);
    return { state: "dismissed" };
  }

  private async merge(
    store: EditorStore,
    key: string,
    body: Record<string, unknown>,
  ) {
    const gap = await this.answerable(store, key);
    const into = await this.answerable(store, id(body.into));
    if (
      gap.id === into.id ||
      gap.space_id !== into.space_id ||
      gap.state !== "open" ||
      into.state !== "open"
    )
      throw conflict();
    await sql`update km.knowledge_gap_questions set gap_id=${into.id}
      where tenant_id=${store.tenant} and gap_id=${gap.id}`.execute(store.tx);
    await sql`delete from km.knowledge_gaps where tenant_id=${store.tenant} and id=${gap.id}`.execute(
      store.tx,
    );
    await this.log(store, "merged", gap.space_id);
    return { merged: true };
  }

  private async split(
    store: EditorStore,
    key: string,
    body: Record<string, unknown>,
  ) {
    const gap = await this.answerable(store, key);
    const question = id(body.questionId);
    if (gap.state === "answered" || gap.state === "dismissed") throw conflict();
    const { rows } = await sql<{
      id: string;
    }>`select id from km.knowledge_gap_questions
      where tenant_id=${store.tenant} and gap_id=${key}`.execute(store.tx);
    if (!rows.some((row) => row.id === question)) throw missing();
    if (rows.length < 2) throw conflict();
    const created = randomUUID();
    await sql`insert into km.knowledge_gaps(tenant_id,id,space_id,assignee_id)
      values(${store.tenant},${created},${gap.space_id},${gap.assignee_id})`.execute(
      store.tx,
    );
    await sql`update km.knowledge_gap_questions set gap_id=${created}
      where tenant_id=${store.tenant} and id=${question}`.execute(store.tx);
    await this.log(store, "split", gap.space_id);
    return { id: created };
  }

  // Whoever asked may take the question back at any moment.
  private async takeBack(store: EditorStore, member: string, key: string) {
    const removed = (
      await sql<{
        gap_id: string;
      }>`delete from km.knowledge_gap_questions where tenant_id=${store.tenant}
        and id=${key} and member_id=${member} returning gap_id`.execute(
        store.tx,
      )
    ).rows[0];
    if (!removed) throw missing();
    await sql`delete from km.knowledge_gaps g where g.tenant_id=${store.tenant} and g.id=${removed.gap_id}
      and ${gapState} in ('open','dismissed') and not exists(select from km.knowledge_gap_questions q
        where (q.tenant_id,q.gap_id)=(g.tenant_id,g.id))`.execute(store.tx);
    await this.log(store, "withdrawn", key, null);
    return { removed: true };
  }
}
