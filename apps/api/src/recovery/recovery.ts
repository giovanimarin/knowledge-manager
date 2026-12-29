// An administrator brings back, as drafts, pages and files of the company that
// a backup has. The maintenance service opens the backup; the drafts are made
// here, with the permissions of now.
import { randomUUID } from "node:crypto";
import {
  removeObject,
  sql,
  type Dependencies,
  type TenantTransaction,
} from "@km/foundation";
import { EditorStore } from "../editor/store.js";
import { validateBlocks } from "../editor/blocks.js";
import {
  assess,
  decisionGroups,
  localMember,
  requireEnrollment,
  requireStepUp,
  type Action,
} from "../identity/policy.js";
import { id, IdentityError } from "../identity/security.js";
import {
  audit,
  changeEpoch,
  member as findMember,
  type Actor,
} from "../identity/sessions.js";

const web = { channel: "web", purpose: "default", external: false };
const may = (
  tx: TenantTransaction,
  tenant: string,
  actor: Actor,
  action: Action,
  resource: string | null,
) => assess(tx, tenant, actor, { action, resource, ...web });

// Who recovers must now be able to read the item and to decide who reads it.
async function recoverable(
  tx: TenantTransaction,
  tenant: string,
  actor: Actor,
  pages: string[],
) {
  const allowed = new Set<string>();
  for (const group of await decisionGroups(tx, tenant, pages))
    if (
      (await may(tx, tenant, actor, "content.read", group[0]!)) &&
      (await may(tx, tenant, actor, "content.acl.manage", group[0]!))
    )
      for (const page of group) allowed.add(page);
  return allowed;
}

// The backup may have left meanwhile. Then nothing stays waiting.
async function request(tx: TenantTransaction, kind: string, catalog: string) {
  const { rows } = await sql<{ asked: boolean }>`
    select km.request_recovery(${kind},${catalog}) asked`.execute(tx);
  if (!rows[0]!.asked) throw new IdentityError(409, "backup_gone");
}

export async function recovery(
  tx: TenantTransaction,
  tenant: string,
  actor: Actor,
  method: string,
  path: string,
  body: Record<string, unknown>,
  query: URLSearchParams,
) {
  const member = localMember(actor);
  requireEnrollment(actor);
  if (!member.admin) throw new IdentityError(403);
  requireStepUp(member);

  if (path === "/v1/backup-items" && method === "GET") {
    const { rows: backups } = await sql<{ id: string; taken_at: Date }>`
      select id,taken_at from km.recovery_backups()`.execute(tx);
    const { rows: catalogs } = await sql`
      select id,backup_id,taken_at,state,problem from km.recovery_catalogs
      where member_id=${member.id} order by created_at desc limit 1`.execute(
      tx,
    );
    const { rows: copies } = await sql<{
      source_page_id: string;
      title: string | null;
    }>`
      select id,source_page_id,title,taken_at,state,problem,copy_page_id,private from km.recovery_copies
      where member_id=${member.id} order by changed_at desc limit 100`.execute(
      tx,
    );
    const { rows: service } = await sql<{ alive: boolean }>`
      select km.recovery_service() alive`.execute(tx);
    // The name of what was erased or is no longer allowed is not shown.
    const { rows: present } = await sql<{ id: string }>`
      select p.id from km.wiki_pages p where p.id=any(${copies.map(({ source_page_id }) => source_page_id)}::uuid[])
        and not exists(select from km.wiki_tombstones t where (t.tenant_id,t.id)=(p.tenant_id,p.id))`.execute(
      tx,
    );
    const allowed = await recoverable(
      tx,
      tenant,
      actor,
      present.map((one) => one.id),
    );
    for (const copy of copies)
      if (!allowed.has(copy.source_page_id)) copy.title = null;
    return {
      service: service[0]!.alive,
      backups,
      catalog: catalogs[0] ?? null,
      copies,
    };
  }

  if (path === "/v1/backup-items/catalogs" && method === "POST") {
    const backup = id(body.backup);
    const found = (
      await sql<{ taken_at: Date }>`
        select taken_at from km.recovery_backups() where id=${backup}`.execute(
        tx,
      )
    ).rows[0];
    if (!found) throw new IdentityError(404);
    // Asking again while it is being opened follows the same request.
    await sql`select pg_advisory_xact_lock(71189056,hashtext(${member.id}))`.execute(
      tx,
    );
    const waiting = (
      await sql<{
        id: string;
        backup_id: string;
      }>`select id,backup_id from km.recovery_catalogs
        where member_id=${member.id} and state='queued'
          and created_at>clock_timestamp()-interval '1 hour'`.execute(tx)
    ).rows[0];
    // One date at a time, so a company does not fill the queue of everyone.
    if (waiting && waiting.backup_id !== backup)
      throw new IdentityError(409, "recovery_busy");
    if (waiting) return { id: waiting.id };
    const key = randomUUID();
    await sql`insert into km.recovery_catalogs(tenant_id,id,member_id,backup_id,taken_at)
      values(${tenant},${key},${member.id},${backup},${found.taken_at})`.execute(
      tx,
    );
    await request(tx, "catalog", key);
    await audit(tx, tenant, member.id, "recovery.open", "success", key);
    return { id: key };
  }

  const one = /^\/v1\/backup-items\/catalogs\/([^/]+)(\/copies)?$/.exec(path);
  if (!one) throw new IdentityError(404);
  const catalog = (
    await sql<{ id: string; backup_id: string; taken_at: Date; state: string }>`
      select id,backup_id,taken_at,state from km.recovery_catalogs
      where id=${id(one[1])} and member_id=${member.id}`.execute(tx)
  ).rows[0];
  if (!catalog || catalog.state !== "ready") throw new IdentityError(404);

  // Only what still exists. What was erased for good is not mentioned.
  const listed = async (pages: string[] | null) => {
    const { rows } = await sql<{
      page_id: string;
      title: string;
      space_id: string;
    }>`select i.page_id,i.kind,i.title,i.space_id,i.space_title,i.updated_at
      from km.recovery_items i join km.wiki_pages p on (p.tenant_id,p.id)=(i.tenant_id,i.page_id)
      where i.catalog_id=${catalog.id} and (${pages}::uuid[] is null or i.page_id=any(${pages}::uuid[]))
        and not exists(select from km.wiki_tombstones t where (t.tenant_id,t.id)=(i.tenant_id,i.page_id))
      order by lower(i.space_title),lower(i.title),i.page_id`.execute(tx);
    const allowed = await recoverable(
      tx,
      tenant,
      actor,
      rows.map(({ page_id }) => page_id),
    );
    return rows.filter(({ page_id }) => allowed.has(page_id));
  };

  if (!one[2] && method === "GET") {
    const term = (query.get("q") ?? "").slice(0, 120).toLowerCase();
    const space = query.get("space") ? id(query.get("space")) : null;
    const all = await listed(null);
    const names = new Map<string, string>();
    for (const item of all as ((typeof all)[number] & {
      space_title: string;
    })[])
      names.set(item.space_id, item.space_title);
    const items = all.filter(
      (item) =>
        (!space || item.space_id === space) &&
        (!term || item.title.toLowerCase().includes(term)),
    );
    return {
      taken_at: catalog.taken_at,
      spaces: [...names].map(([key, title]) => ({ id: key, title })),
      items: items.slice(0, 100),
      more: items.length > 100,
    };
  }

  if (one[2] && method === "POST") {
    if (
      !Array.isArray(body.pages) ||
      !body.pages.length ||
      body.pages.length > 100
    )
      throw new IdentityError(400);
    const asked = [...new Set(body.pages.map(id))];
    const items = await listed(asked);
    // An item of another company and one that does not exist look the same.
    if (items.length !== asked.length) throw new IdentityError(404);
    for (const item of items) {
      const { rows } = await sql<{ id: string }>`
        insert into km.recovery_copies as c(tenant_id,member_id,catalog_id,backup_id,taken_at,source_page_id,title)
        values(${tenant},${member.id},${catalog.id},${catalog.backup_id},${catalog.taken_at},${item.page_id},${item.title})
        on conflict(tenant_id,member_id,backup_id,source_page_id) do update
          set state='queued',problem=null,copy_page_id=null,catalog_id=excluded.catalog_id,changed_at=clock_timestamp()
          -- The same request again gives the same copy, unless it failed or the
          -- copy was thrown away.
          where c.state='failed' or (c.state='done' and not exists(select from km.wiki_pages p
            where (p.tenant_id,p.id)=(c.tenant_id,c.copy_page_id) and p.deleted_batch is null))
        returning id`.execute(tx);
      if (rows[0])
        await audit(
          tx,
          tenant,
          member.id,
          "recovery.request",
          "success",
          item.page_id,
        );
    }
    await request(tx, "recover", catalog.id);
    return { requested: items.length };
  }
  throw new IdentityError(404);
}

type Payload = {
  title: string;
  content: string;
  blocks: unknown;
  tags: string[];
  category: string | null;
  uploaded: boolean;
  files: {
    id: string;
    original: string;
    filename: string;
    content_type: string;
    sha256: string;
    size: number;
  }[];
};
class Refusal extends Error {}

async function privateSpace(
  tx: TenantTransaction,
  tenant: string,
  actor: Extract<Actor, { kind: "member" }>,
) {
  const present = (
    await sql<{ id: string }>`select w.id from km.wiki_spaces w
      join km.private_resources v on (v.tenant_id,v.id)=(w.tenant_id,w.id)
      where v.member_id=${actor.member.id} and w.deleted_batch is null
      order by w.id limit 1`.execute(tx)
  ).rows[0];
  if (!(await may(tx, tenant, actor, "content.edit", present?.id ?? null)))
    throw new Refusal("no_access");
  if (present) return present.id;
  const key = randomUUID();
  await sql`insert into km.identity_resources(tenant_id,id,parent_id,classification)
    values(${tenant},${key},null,'restricted')`.execute(tx);
  await sql`insert into km.private_resources(tenant_id,id,member_id)
    values(${tenant},${key},${actor.member.id})`.execute(tx);
  await sql`insert into km.wiki_spaces(tenant_id,id,title,metadata_schema)
    values(${tenant},${key},'Recuperados do backup','{}'::jsonb)`.execute(tx);
  await audit(tx, tenant, actor.member.id, "wiki.space.create", "success", key);
  return key;
}

async function draft(
  tx: TenantTransaction,
  tenant: string,
  person: Awaited<ReturnType<typeof findMember>>,
  copy: {
    id: string;
    source_page_id: string;
    taken_at: Date;
    payload: Payload;
  },
) {
  if (!person?.admin) throw new Refusal("no_access");
  // The code was asked when the person requested it.
  const actor = {
    kind: "member" as const,
    member: { ...person, session_id: "", stepped_up: true },
  };
  const { payload } = copy;
  const source = copy.source_page_id;
  const current = (
    await sql<{
      space_id: string;
      parent_id: string | null;
      classification: string;
      above: string | null;
      plain: boolean;
    }>`select p.space_id,p.parent_id,r.classification,r.parent_id above,
        p.deleted_batch is null and w.deleted_batch is null
          and not exists(select from km.identity_grants g where (g.tenant_id,g.resource_id)=(p.tenant_id,p.id))
          and not exists(select from km.private_resources v where (v.tenant_id,v.id)=(p.tenant_id,p.id))
          and not exists(select from km.ingest_restricted_files f where (f.tenant_id,f.page_id)=(p.tenant_id,p.id)) plain
      from km.wiki_pages p join km.identity_resources r on (r.tenant_id,r.id)=(p.tenant_id,p.id)
      join km.wiki_spaces w on (w.tenant_id,w.id)=(p.tenant_id,p.space_id)
      where p.id=${source} and not exists(select from km.wiki_tombstones t where (t.tenant_id,t.id)=(p.tenant_id,p.id))`.execute(
      tx,
    )
  ).rows[0];
  if (!current) throw new Refusal("erased");
  if (!(await recoverable(tx, tenant, actor, [source])).has(source))
    throw new Refusal("no_access");
  // Beside the present item, with the same rules above it. When the item has
  // rules of its own or is in the trash, only who recovered reaches the copy.
  const beside =
    current.plain &&
    current.above === (current.parent_id ?? current.space_id) &&
    (await may(tx, tenant, actor, "content.edit", current.above));
  const space = beside
    ? current.space_id
    : await privateSpace(tx, tenant, actor);
  const parent = beside ? current.parent_id : null;

  // A file erased by itself after it was taken out does not return either.
  const { rows: kept } = await sql<{ id: string }>`
    select id from km.wiki_attachments
    where id=any(${payload.files.map(({ original }) => original)}::uuid[])`.execute(
    tx,
  );
  const remaining = new Set(kept.map((one) => one.id));
  const files = payload.files.filter(({ original }) => remaining.has(original));
  const added = files.reduce((sum, { size }) => sum + Number(size), 0);
  if (added) {
    // As in the attachments of a page. What was sent as knowledge only counts
    // when there is a contracted limit.
    const full = (
      await sql<{ full: boolean }>`select case when e.tenant_id is not null
          then coalesce(e.expires_at<=clock_timestamp(),false) or ${added}+used.total>e.storage_bytes
          else not ${payload.uploaded} and ${added}+used.total>50*1024*1024 end "full"
        from (select coalesce(sum(coalesce(f.object_size,octet_length(f.bytes))),0) total from km.wiki_attachments f
          where exists(select from km.tenant_entitlements)
            or km.counted_attachment(f.tenant_id,f.page_id,f.id)) used
        left join km.tenant_entitlements e on e.tenant_id=${tenant}`.execute(tx)
    ).rows[0]!.full;
    if (full) throw new Refusal("quota");
  }

  const date = copy.taken_at.toLocaleDateString("pt-BR");
  const title = payload.title.slice(0, 160 - 30) + ` (recuperado de ${date})`;
  const content = payload.uploaded
    ? `Arquivo recuperado do backup de ${date}. O conteúdo está no anexo.`
    : payload.content;
  let blocks: ReturnType<typeof validateBlocks> = [];
  if (!payload.uploaded)
    try {
      blocks = validateBlocks(payload.blocks);
    } catch {
      // The text alone opens as one block in the editor.
    }
  const key = randomUUID();
  await sql`insert into km.identity_resources(tenant_id,id,parent_id,classification)
    values(${tenant},${key},${parent ?? space},${current.classification})`.execute(
    tx,
  );
  await sql`insert into km.wiki_pages(tenant_id,id,space_id,parent_id,position,title,content,blocks,tags,category,author_id)
    values(${tenant},${key},${space},${parent},(select coalesce(max(position),-1)+1 from km.wiki_pages
        where space_id=${space} and parent_id is not distinct from ${parent}::uuid),
      ${title},${content},${JSON.stringify(blocks)}::jsonb,${payload.tags}::text[],${payload.category},${person.id})`.execute(
    tx,
  );
  for (const file of files)
    await sql`insert into km.wiki_attachments(tenant_id,page_id,id,filename,content_type,object_size,sha256,scan_state)
      values(${tenant},${key},${file.id},${file.filename},${file.content_type},${file.size},${file.sha256},'clean')`.execute(
      tx,
    );
  await new EditorStore(tx, tenant, actor).saveVersion({
    id: key,
    space_id: space,
    revision: 1,
    title,
    content,
    blocks,
  });
  await changeEpoch(tx, tenant);
  await audit(tx, tenant, person.id, "recovery.copy", "success", key);
  await sql`update km.recovery_copies set state='done',payload=null,copy_page_id=${key},private=${!beside},uploaded=${payload.uploaded},files=${payload.uploaded ? files.map((file) => file.id) : []}::uuid[],
    changed_at=clock_timestamp() where id=${copy.id}`.execute(tx);
  return payload.files.filter((file) => !files.includes(file));
}

export async function finishCopies(dependencies: Dependencies, tenant: string) {
  for (;;) {
    let files: string[] = [];
    let taken: string | undefined;
    try {
      const unused = await dependencies.inTenant(tenant, async (tx) => {
        const next = (
          await sql<{ id: string; member_id: string }>`
            select id,member_id from km.recovery_copies where state='extracted'
            order by changed_at,id limit 1`.execute(tx)
        ).rows[0];
        if (!next) return null;
        // The person before the content, in the order of every other writing.
        const person = await findMember(tx, tenant, "id", next.member_id);
        await sql`select pg_advisory_xact_lock(71189004,hashtext(${tenant}))`.execute(
          tx,
        );
        const copy = (
          await sql<{
            id: string;
            source_page_id: string;
            taken_at: Date;
            payload: Payload;
          }>`select id,source_page_id,taken_at,payload from km.recovery_copies
            where id=${next.id} and state='extracted' for update`.execute(tx)
        ).rows[0];
        if (!copy) return [];
        taken = copy.id;
        files = copy.payload.files.map(({ id: file }) => file);
        return draft(tx, tenant, person, copy);
      });
      if (!unused) return;
      for (const { id: file } of unused) await removeObject(tenant, file);
    } catch (error) {
      if (!taken) throw error;
      const refused = error instanceof Refusal;
      const problem = refused ? error.message : "unexpected";
      // Without a decision, the next turns try the same copy for a while.
      const { numAffectedRows } = await dependencies.inTenant(tenant, (tx) =>
        sql`update km.recovery_copies set state='failed',problem=${problem},payload=null,
          changed_at=clock_timestamp() where id=${taken} and state='extracted'
          and (${refused} or changed_at<clock_timestamp()-interval '10 minutes')`.execute(
          tx,
        ),
      );
      if (!numAffectedRows) throw error;
      for (const file of files) await removeObject(tenant, file);
    }
  }
}

export function runRecovery(dependencies: Dependencies) {
  let stopped = false;
  let timer: NodeJS.Timeout;
  const turn = async () => {
    try {
      const { rows } = await sql<{ tenant_id: string }>`
        select tenant_id from km.recovery_waiting()`.execute(
        dependencies.database,
      );
      for (const { tenant_id } of rows)
        await finishCopies(dependencies, tenant_id).catch(() =>
          console.warn(
            JSON.stringify({ service: "recovery", event: "copy_failed" }),
          ),
        );
    } catch {
      // The database may be restarting. The next turn tries again.
    } finally {
      if (!stopped) timer = setTimeout(() => void turn(), 2000).unref();
    }
  };
  timer = setTimeout(() => void turn(), 1000).unref();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
