// Takes one organization back to the moment of a backup. What comes back is
// prepared and checked with everyone working. The change is one transaction, in
// which only that organization waits, so it ends whole or does nothing.
import { randomUUID } from "node:crypto";
import { mkdir, rename, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import {
  removeObject,
  required,
  sql,
  tenantTables,
  type MaintenanceDatabase,
} from "@km/foundation";
import {
  clearStaged,
  opened,
  staged,
  store,
  through,
  type Asked,
} from "./area.js";
import {
  backup,
  backupPath,
  discard,
  requireSpace,
  type Progress,
} from "./backup.js";
import { copyRows, Failure } from "./tools.js";

const objects = join(required("STORAGE_PATH"), "objects");
const comes = Object.entries(tenantTables)
  .filter(([, treatment]) => ["restored", "added"].includes(treatment))
  .map(([name]) => name);
type Column = { table: string; name: string; key: boolean };

export async function clearPrepared(database: MaintenanceDatabase) {
  const { rows } = await sql<{ name: string }>`
    select tablename name from pg_tables where schemaname='km_restore'`.execute(
    database,
  );
  for (const { name } of rows)
    await sql`drop table ${sql.table("km_restore." + name)}`.execute(database);
}

// Fails when a table with data of an organization has no decision.
export async function layout(database: MaintenanceDatabase) {
  const { rows } = await sql<Column & { tenant: boolean }>`
    select c.relname "table",a.attname "name",
      coalesce(a.attnum=any(i.indkey),false) "key",
      exists(select from pg_attribute t where t.attrelid=c.oid and t.attname='tenant_id' and not t.attisdropped) tenant
    from pg_class c join pg_attribute a on a.attrelid=c.oid and a.attnum>0 and not a.attisdropped and a.attgenerated=''
    left join pg_index i on i.indrelid=c.oid and i.indisprimary
    where c.relnamespace='km'::regnamespace and c.relkind in ('r','p') order by c.relname,a.attnum`.execute(
    database,
  );
  const columns = new Map<string, Column[]>();
  for (const row of rows) {
    if (!row.tenant) continue;
    if (!(row.table in tenantTables)) throw new Failure("unknown_table");
    columns.set(row.table, [...(columns.get(row.table) ?? []), row]);
  }
  return columns;
}

const names = (columns: Column[], prefix = "") =>
  sql.join(
    columns.map(({ name }) => sql.ref(prefix + name)),
    sql`,`,
  );
const same = (columns: Column[], left: string, right: string) =>
  sql.join(
    columns
      .filter(({ key }) => key)
      .map(
        ({ name }) =>
          sql`${sql.ref(left + "." + name)}=${sql.ref(right + "." + name)}`,
      ),
    sql` and `,
  );

async function prepare(
  database: MaintenanceDatabase,
  area: MaintenanceDatabase,
  tenant: string,
  columns: Map<string, Column[]>,
  report: Progress,
) {
  const present =
    await sql`select from km.organizations where tenant_id=${tenant}`.execute(
      area,
    );
  if (!present.rows.length) throw new Failure("no_company");
  await clearPrepared(database);
  let done = 0;
  for (const table of comes) {
    await report("copying", done++, comes.length);
    const list = columns.get(table)!;
    const target = sql.table("km_restore." + table);
    await sql`create unlogged table ${target} as select ${names(list)}
      from ${sql.table("km." + table)} with no data`.execute(database);
    await copyRows(
      table,
      list.map(({ name }) => name),
      tenant,
    );
    await sql`create unique index on ${target}(${names(list.filter(({ key }) => key))})`.execute(
      database,
    );
    await sql`analyze ${target}`.execute(database);
  }
  await remember(database, tenant);
}

// What has to be known of the copy before anything is taken out of it.
export async function remember(tx: MaintenanceDatabase, tenant: string) {
  // Content of a connected origin is a mirror of it, and stays as it is now,
  // with the access its origin gives. So does a file that was still being read
  // that day: the copy has nothing of it.
  await sql`create unlogged table km_restore.untouched as
    select o.page_id id from km_restore.ingest_objects o
      left join km_restore.ingest_sources s on s.id=o.source_id
      where o.page_id is not null and (o.version='' or s.provider is distinct from 'upload')
    union select p.id from km_restore.wiki_pages p join km_restore.ingest_sources s on s.id=p.source_id
      where s.provider is distinct from 'upload'
    union select o.page_id from km.ingest_objects o join km.ingest_sources s on (s.tenant_id,s.id)=(o.tenant_id,o.source_id)
      where o.tenant_id=${tenant} and o.page_id is not null and s.provider is distinct from 'upload'`.execute(
    tx,
  );
  await sql`create unlogged table km_restore.held (id uuid primary key)`.execute(
    tx,
  );
}

// What the present rules leave out. It runs again inside the change, because
// something may be erased or closed after the preparation.
export async function settle(tx: MaintenanceDatabase, tenant: string) {
  await sql`create unlogged table km_restore.kept_pages as
    select p.id from km.wiki_pages p left join km.ingest_sources s on (s.tenant_id,s.id)=(p.tenant_id,p.source_id)
    where p.tenant_id=${tenant} and (exists(select from km_restore.untouched u where u.id=p.id)
      or (p.source_id is not null and s.provider is distinct from 'upload')
      or exists(select from km.ingest_origin_acl a where (a.tenant_id,a.page_id)=(p.tenant_id,p.id)))`.execute(
    tx,
  );
  await sql`delete from km_restore.ingest_sources where provider is distinct from 'upload'`.execute(
    tx,
  );
  await sql`delete from km_restore.wiki_spaces s where exists(select from km.wiki_tombstones t
    where t.tenant_id=${tenant} and t.id=s.id)`.execute(tx);
  await sql`delete from km_restore.ingest_sources s
    where not exists(select from km_restore.wiki_spaces w where w.id=s.space_id)`.execute(
    tx,
  );
  await sql`delete from km_restore.wiki_pages p where
    exists(select from km.wiki_tombstones t where t.tenant_id=${tenant} and t.id=p.id)
    or exists(select from km_restore.kept_pages k where k.id=p.id)
    or not exists(select from km_restore.wiki_spaces w where w.id=p.space_id)
    or (p.source_id is not null and not exists(select from km_restore.ingest_sources s where s.id=p.source_id))
    or exists(select from km_restore.untouched u where u.id=p.id)`.execute(tx);
  await arrive(tx, tenant);
  await sql`delete from km_restore.ingest_objects o
    where o.page_id is null or not exists(select from km_restore.wiki_pages p where p.id=o.page_id)`.execute(
    tx,
  );
  await sql`delete from km_restore.wiki_attachments a where
    not exists(select from km_restore.wiki_pages p where p.id=a.page_id)
    or exists(select from km.wiki_tombstones t where t.tenant_id=${tenant} and t.id=a.id)
    or exists(select from km_restore.ingest_objects o where o.pending_attachment=a.id)`.execute(
    tx,
  );
  await sql`update km_restore.ingest_objects set status='ready',error=null,pending_version=null,pending_attachment=null
    where pending_attachment is not null and version<>''`.execute(tx);
  for (const table of [
    "wiki_comments",
    "editor_versions",
    "editor_states",
    "editor_reviews",
    "editor_publications",
    "ingest_publication_files",
    "knowledge_versions",
    "knowledge_version_parts",
    "knowledge_marks",
    "ingest_generations",
    "ingest_chunks",
  ])
    await sql`delete from ${sql.table("km_restore." + table)} x
      where not exists(select from km_restore.wiki_pages p where p.id=x.page_id)`.execute(
      tx,
    );
  // A comment that its author deleted keeps only its place above the answers.
  const erased = sql`exists(select from km.wiki_tombstones t where t.tenant_id=${tenant} and t.id=c.id)`;
  await sql`delete from km_restore.wiki_comments c where c.root_id is not null and ${erased}`.execute(
    tx,
  );
  await sql`delete from km_restore.wiki_comments c where ${erased}
    and not exists(select from km_restore.wiki_comments r where r.page_id=c.page_id and r.root_id=c.id)`.execute(
    tx,
  );
  await sql`update km_restore.wiki_comments c set body='',history='[]',mentions='{}' where ${erased}`.execute(
    tx,
  );
  for (const table of [
    "ingest_publication_files",
    "knowledge_version_parts",
    "ingest_progress",
    "ingest_chunks",
  ])
    await sql`delete from ${sql.table("km_restore." + table)} x where x.attachment_id is not null
      and not exists(select from km_restore.wiki_attachments a where a.id=x.attachment_id)`.execute(
      tx,
    );
  // The search is only as good as the model that prepared it.
  await sql`delete from km_restore.ingest_generations g where g.profile<>coalesce((select 'tenant-v'||p.version from km.ingest_profiles p
    where p.tenant_id=${tenant} and p.state='active'),'local-lexical-v1')`.execute(
    tx,
  );
  await sql`delete from km_restore.ingest_chunks c
    where not exists(select from km_restore.ingest_generations g where g.page_id=c.page_id)`.execute(
    tx,
  );
  await sql`delete from km_restore.wiki_templates t where t.space_id is not null
    and not exists(select from km_restore.wiki_spaces w where w.id=t.space_id)`.execute(
    tx,
  );
  // What was taken out of the answers later stays out. A page that has another
  // publication now goes back to the one of that day.
  await sql`update km_restore.editor_publications s set withdrawn_at=coalesce(
      (select x.withdrawn_at from km.editor_publications x where x.tenant_id=${tenant} and (x.page_id,x.id)=(s.page_id,s.id)),clock_timestamp())
    where s.withdrawn_at is null and (
      exists(select from km.departed_access d where d.tenant_id=${tenant} and d.id=s.page_id and d.withdrawn
        and not exists(select from km.wiki_pages p where p.tenant_id=${tenant} and p.id=d.id))
      or (exists(select from km.editor_publications x where x.tenant_id=${tenant} and x.page_id=s.page_id)
        and not exists(select from km.editor_publications x where x.tenant_id=${tenant} and x.page_id=s.page_id and x.withdrawn_at is null)))`.execute(
    tx,
  );
  // A conversation that its owner deleted stays deleted.
  await sql`delete from km_restore.conversations c where exists(select from km.conversations n
    where n.tenant_id=${tenant} and n.id=c.id and n.deleted_at is not null)`.execute(
    tx,
  );
  for (const table of ["conversation_turns", "conversation_shares"])
    await sql`delete from ${sql.table("km_restore." + table)} x
      where not exists(select from km_restore.conversations c where c.id=x.conversation_id)`.execute(
      tx,
    );
  await sql`update km_restore.conversations c set classification=n.classification
    from km.conversations n where n.tenant_id=${tenant} and n.id=c.id`.execute(
    tx,
  );
  // Nothing that was waiting that day runs again.
  await sql`update km_restore.conversation_turns t set
      state=case when state in ('queued','running') then 'cancelled' else state end,fence=null,lease_until=null,
      channel_link_id=(select l.id from km.channel_links l where l.tenant_id=${tenant} and l.id=t.channel_link_id)`.execute(
    tx,
  );
  await sql`delete from km_restore.knowledge_gap_questions q where exists(select from km.wiki_tombstones t
    where t.tenant_id=${tenant} and t.id=q.id)`.execute(tx);
  await sql`delete from km_restore.knowledge_gaps g where
    not exists(select from km_restore.wiki_spaces w where w.id=g.space_id)
    or (g.page_id is null and g.dismissed_at is null
      and not exists(select from km_restore.knowledge_gap_questions q where q.gap_id=g.id))`.execute(
    tx,
  );
  await sql`delete from km_restore.knowledge_gap_questions q
    where not exists(select from km_restore.knowledge_gaps g where g.id=q.gap_id)`.execute(
    tx,
  );
  await sql`update km_restore.knowledge_gap_questions q set turn_id=null where turn_id is not null
    and not exists(select from km_restore.conversation_turns t where t.id=q.turn_id)`.execute(
    tx,
  );
}

// Where each page that no longer exists goes: under what was above it when it
// left. If that is gone and had rules of its own, nothing would protect the page
// as before, so it does not come back, nor does what is below it.
async function arrive(tx: MaintenanceDatabase, tenant: string) {
  await sql`create unlogged table km_restore.arrivals as
    with recursive final as (
      select id from km_restore.kept_pages union select id from km_restore.wiki_pages
    ), spaces as (
      select id from km_restore.wiki_spaces union
      select p.space_id from km.wiki_pages p join km_restore.kept_pages k on k.id=p.id where p.tenant_id=${tenant}
    ), start as (
      select p.id,coalesce(d.parent_id,p.parent_id,p.space_id) above from km_restore.wiki_pages p
        left join km.departed_access d on d.tenant_id=${tenant} and d.id=p.id
        where not exists(select from km.wiki_pages n where n.tenant_id=${tenant} and n.id=p.id)
    ), walk as (
      select id,above from start
      union select w.id,d.parent_id from walk w join km.departed_access d on d.tenant_id=${tenant} and d.id=w.above and not d.ruled
        where not exists(select from final f where f.id=w.above) and not exists(select from spaces f where f.id=w.above)
          and not exists(select from km.identity_resources r where r.tenant_id=${tenant} and r.id=w.above)
    ), found as (
      select w.id,w.above,exists(select from spaces f where f.id=w.above) in_space from walk w
        where exists(select from final f where f.id=w.above) or exists(select from spaces f where f.id=w.above)
    ), held as (
      select s.id from start s where not exists(select from found f where f.id=s.id)
      union select f.id from found f join held h on h.id=f.above
    ) select s.id,f.above,f.in_space,exists(select from held h where h.id=s.id) held
      from start s left join found f on f.id=s.id`.execute(tx);
  await sql`insert into km_restore.held select id from km_restore.arrivals where held on conflict do nothing`.execute(
    tx,
  );
  await sql`delete from km_restore.wiki_pages p using km_restore.arrivals a where a.held and a.id=p.id`.execute(
    tx,
  );
}

// The rules of what comes back are the ones it had when it left, not older ones.
async function returnAccess(
  tx: MaintenanceDatabase,
  tenant: string,
  columns: Map<string, Column[]>,
) {
  await sql`update km_restore.identity_resources r set classification=d.classification
    from km.departed_access d where d.tenant_id=${tenant} and d.id=r.id and d.classification is not null`.execute(
    tx,
  );
  for (const { table, key } of accessTables) {
    const target = sql.table("km_restore." + table);
    const list = columns.get(table)!;
    await sql`delete from ${target} x using km.departed_access d
      where d.tenant_id=${tenant} and d.id=${sql.ref("x." + key)}`.execute(tx);
    await sql`insert into ${target}(${names(list)}) select ${names(list, "r.")}
      from km.departed_access d
      cross join lateral jsonb_populate_recordset(null::${sql.table("km." + table)},d.content->${table}) r
      where d.tenant_id=${tenant}`.execute(tx);
  }
  // Nothing says that these were not taken back later.
  await sql`delete from km_restore.identity_grants x where x.effect='allow'
    and not exists(select from km.departed_access d where d.tenant_id=${tenant} and d.id=x.resource_id)`.execute(
    tx,
  );
  await sql`delete from km_restore.conversation_shares x
    where not exists(select from km.departed_access d where d.tenant_id=${tenant} and d.id=x.conversation_id)`.execute(
    tx,
  );
}

// Where each page stays. What still exists keeps its present place, so nobody
// gets back an access that a later move or rule took away.
export async function place(
  tx: MaintenanceDatabase,
  tenant: string,
  columns: Map<string, Column[]>,
) {
  // Pages that stay need what is above them when it has rules of its own.
  await sql`insert into km_restore.kept_pages with recursive above as (
      select p.parent_id id from km.wiki_pages p where p.tenant_id=${tenant} and p.parent_id is not null
        and (exists(select from km_restore.kept_pages k where k.id=p.id) or exists(select from km_restore.wiki_pages s where s.id=p.id))
      union select p.parent_id from km.wiki_pages p join above a on a.id=p.id
        where p.tenant_id=${tenant} and p.parent_id is not null)
    select a.id from above a join km.identity_resources r on r.tenant_id=${tenant} and r.id=a.id
    left join km.identity_resources u on (u.tenant_id,u.id)=(r.tenant_id,r.parent_id)
    where not exists(select from km_restore.wiki_pages s where s.id=a.id)
      and not exists(select from km_restore.kept_pages k where k.id=a.id)
      and (r.classification is distinct from u.classification
        or exists(select from km.identity_grants g where (g.tenant_id,g.resource_id)=(r.tenant_id,r.id))
        or exists(select from km.private_resources v where (v.tenant_id,v.id)=(r.tenant_id,r.id))
        or exists(select from km.ingest_restricted_files f where (f.tenant_id,f.page_id)=(r.tenant_id,r.id)))`.execute(
    tx,
  );
  await sql`create unlogged table km_restore.kept_spaces as
    select w.id from km.wiki_spaces w where w.tenant_id=${tenant}
      and not exists(select from km_restore.wiki_spaces s where s.id=w.id)
      and (exists(select from km.ingest_sources s where (s.tenant_id,s.space_id)=(w.tenant_id,w.id) and s.provider<>'upload')
        or exists(select from km.wiki_pages p where (p.tenant_id,p.space_id)=(w.tenant_id,w.id)
          and (exists(select from km_restore.kept_pages k where k.id=p.id) or exists(select from km_restore.wiki_pages s where s.id=p.id))))`.execute(
    tx,
  );
  await sql`create unlogged table km_restore.places as
    with recursive final as (
      select id from km_restore.kept_pages union select id from km_restore.wiki_pages
    ), up as (
      select p.id,p.space_id,p.parent_id,p.position,1 depth from km.wiki_pages p join final using(id) where p.tenant_id=${tenant}
      union all
      -- Climbs over the pages that leave.
      select u.id,u.space_id,p.parent_id,u.position,u.depth+1 from up u
        join km.wiki_pages p on p.tenant_id=${tenant} and p.id=u.parent_id
        where not exists(select from final f where f.id=u.parent_id)
    )
    select distinct on (id) id,space_id,parent_id,position,true present from up order by id,depth desc`.execute(
    tx,
  );
  await sql`insert into km_restore.places select s.id,case when a.in_space then a.above else s.space_id end,
      case when not a.in_space then a.above end,s.position,false
    from km_restore.wiki_pages s join km_restore.arrivals a on a.id=s.id`.execute(
    tx,
  );
  // A page follows the space of the one above it.
  await sql`with recursive tree as (
      select id,space_id from km_restore.places where parent_id is null
      union all select p.id,t.space_id from km_restore.places p join tree t on p.parent_id=t.id
    ) update km_restore.places p set space_id=t.space_id from tree t where t.id=p.id and t.space_id<>p.space_id`.execute(
    tx,
  );
  await sql`update km_restore.wiki_pages s set space_id=p.space_id,parent_id=p.parent_id,position=p.position
    from km_restore.places p where p.id=s.id`.execute(tx);
  await sql`delete from km_restore.wiki_relations r where
    not exists(select from km_restore.places p where p.id=r.source_id) or not exists(select from km_restore.places p where p.id=r.target_id)`.execute(
    tx,
  );
  await sql`update km_restore.knowledge_marks m set other_id=null
    where other_id is not null and not exists(select from km_restore.places p where p.id=m.other_id)`.execute(
    tx,
  );
  await sql`update km_restore.knowledge_gaps g set page_id=null
    where page_id is not null and not exists(select from km_restore.places p where p.id=g.page_id)`.execute(
    tx,
  );
  // The rules of what no longer exists. People, groups and roles are the present
  // ones.
  await sql`delete from km_restore.identity_resources r where
    exists(select from km.identity_resources n where n.tenant_id=${tenant} and n.id=r.id)
    or not (exists(select from km_restore.wiki_spaces w where w.id=r.id)
      or exists(select from km_restore.wiki_pages p where p.id=r.id))`.execute(
    tx,
  );
  await sql`update km_restore.identity_resources r set parent_id=coalesce(p.parent_id,p.space_id)
    from km_restore.places p where p.id=r.id`.execute(tx);
  await returnAccess(tx, tenant, columns);
  await sql`delete from km_restore.identity_grants g where g.resource_id is null
    or not exists(select from km_restore.identity_resources r where r.id=g.resource_id)
    or not exists(select from km.identity_roles r where r.tenant_id=${tenant} and r.id=g.role_id)
    or (g.member_id is not null and not exists(select from km.memberships m
      where m.tenant_id=${tenant} and m.id=g.member_id and m.state='active'))
    or (g.group_id is not null and not exists(select from km.identity_groups m where m.tenant_id=${tenant} and m.id=g.group_id))
    or (g.client_id is not null and not exists(select from km.service_clients m where m.tenant_id=${tenant} and m.id=g.client_id))`.execute(
    tx,
  );
  await sql`delete from km_restore.private_resources v
    where not exists(select from km_restore.identity_resources r where r.id=v.id)`.execute(
    tx,
  );
  for (const table of ["ingest_restricted_files", "ingest_origin_denials"])
    await sql`delete from ${sql.table("km_restore." + table)} x
      where not exists(select from km_restore.identity_resources r where r.id=x.page_id)`.execute(
      tx,
    );
  for (const [table, column] of [
    ["editor_space_policy", "space_id"],
    ["conversation_shares", "conversation_id"],
  ] as const)
    await sql`delete from ${sql.table("km_restore." + table)} x where exists(select from
      ${sql.table(table === "editor_space_policy" ? "km.wiki_spaces" : "km.conversations")} n
      where n.tenant_id=${tenant} and n.id=${sql.ref("x." + column)})
      or not exists(select from ${sql.table(table === "editor_space_policy" ? "km_restore.wiki_spaces" : "km_restore.conversations")} s
        where s.id=${sql.ref("x." + column)})`.execute(tx);
}

// From what depends to what it depends on.
const bound = [
  "ingest_chunks",
  "ingest_generations",
  "knowledge_marks",
  "knowledge_version_parts",
  "knowledge_versions",
  "ingest_publication_files",
  "editor_publications",
  "editor_reviews",
  "editor_states",
  "editor_versions",
  "wiki_comments",
  "wiki_attachments",
];

// Who reaches what, by the thing it is about.
const accessTables = [
  { table: "identity_grants", key: "resource_id" },
  { table: "private_resources", key: "id" },
  { table: "ingest_restricted_files", key: "page_id" },
  { table: "ingest_origin_denials", key: "page_id" },
  { table: "editor_space_policy", key: "space_id" },
  { table: "conversation_shares", key: "conversation_id" },
];
const accessOf = (tenant: string, id: string) =>
  sql`jsonb_strip_nulls(jsonb_build_object(${sql.join(
    accessTables.map(
      ({ table, key }) => sql`${sql.lit(table)},
        (select jsonb_agg(to_jsonb(a)) from ${sql.table("km." + table)} a
          where a.tenant_id=${tenant} and ${sql.ref("a." + key)}=${sql.ref(id)})`,
    ),
  )}))`;
const remembered = sql`on conflict(tenant_id,id) do update set parent_id=excluded.parent_id,
  classification=excluded.classification,ruled=excluded.ruled,withdrawn=excluded.withdrawn,content=excluded.content`;

export async function change(
  tx: MaintenanceDatabase,
  tenant: string,
  columns: Map<string, Column[]>,
) {
  let rows = 0;
  const run = async (query: ReturnType<typeof sql>) => {
    rows += Number((await query.execute(tx)).numAffectedRows ?? 0);
  };
  const missing = (table: string) =>
    sql`not exists(select from ${sql.table("km_restore." + table)} s where ${same(columns.get(table)!, "s", "x")})`;
  const leaves = sql`(select p.id from km.wiki_pages p where p.tenant_id=${tenant}
    and not exists(select from km_restore.kept_pages k where k.id=p.id))`;

  // Pages that stay stop depending on the ones that leave.
  await run(sql`update km.wiki_pages p set space_id=l.space_id,parent_id=l.parent_id from km_restore.places l
    where p.tenant_id=${tenant} and p.id=l.id and l.present
      and (p.space_id,p.parent_id) is distinct from (l.space_id,l.parent_id)`);
  await run(sql`update km.identity_resources r set parent_id=coalesce(l.parent_id,l.space_id) from km_restore.places l
    where r.tenant_id=${tenant} and r.id=l.id and l.present
      and r.parent_id is distinct from coalesce(l.parent_id,l.space_id)`);

  await sql`create unlogged table km_restore.leaving as
    select p.id from km.wiki_pages p where p.tenant_id=${tenant} and not exists(select from km_restore.places l where l.id=p.id)
    union all select w.id from km.wiki_spaces w where w.tenant_id=${tenant}
      and not exists(select from km_restore.wiki_spaces s where s.id=w.id)
      and not exists(select from km_restore.kept_spaces k where k.id=w.id)`.execute(
    tx,
  );
  // If it comes back one day, it is with the access it has now.
  await sql`insert into km.departed_access(tenant_id,id,parent_id,classification,ruled,withdrawn,content)
    select r.tenant_id,r.id,r.parent_id,r.classification,
      r.parent_id is null or r.classification is distinct from u.classification or c.content<>'{}',
      exists(select from km.editor_publications p where p.tenant_id=${tenant} and p.page_id=r.id)
        and not exists(select from km.editor_publications p where p.tenant_id=${tenant} and p.page_id=r.id and p.withdrawn_at is null),
      c.content
    from km_restore.leaving l join km.identity_resources r on r.tenant_id=${tenant} and r.id=l.id
    left join km.identity_resources u on (u.tenant_id,u.id)=(r.tenant_id,r.parent_id)
    cross join lateral (select ${accessOf(tenant, "l.id")} content) c ${remembered}`.execute(
    tx,
  );

  const { rows: files } = await sql<{ id: string }>`
    select x.id from km.wiki_attachments x where x.tenant_id=${tenant} and x.object_size is not null
      and x.page_id in ${leaves} and ${missing("wiki_attachments")}`.execute(
    tx,
  );
  await run(sql`delete from km.wiki_relations x where x.tenant_id=${tenant} and ${missing("wiki_relations")}
    and not (exists(select from km_restore.kept_pages k where k.id=x.source_id) and exists(select from km_restore.kept_pages k where k.id=x.target_id))`);
  await run(
    sql`delete from km.knowledge_gap_questions x where x.tenant_id=${tenant} and ${missing("knowledge_gap_questions")}`,
  );
  await run(
    sql`delete from km.knowledge_gaps x where x.tenant_id=${tenant} and ${missing("knowledge_gaps")}`,
  );
  await run(sql`delete from km.ingest_progress x using km.ingest_sources o
    where x.tenant_id=${tenant} and (o.tenant_id,o.id)=(x.tenant_id,x.source_id) and o.provider='upload'
      and ${missing("ingest_progress")} and not exists(select from km.ingest_objects f join km_restore.kept_pages k on k.id=f.page_id
        where (f.tenant_id,f.source_id,f.remote_key)=(x.tenant_id,x.source_id,x.remote_key))`);
  await run(sql`delete from km.ingest_objects x using km.ingest_sources o
    where x.tenant_id=${tenant} and (o.tenant_id,o.id)=(x.tenant_id,x.source_id) and o.provider='upload'
      and ${missing("ingest_objects")} and not exists(select from km_restore.kept_pages k where k.id=x.page_id)`);
  for (const table of bound)
    await run(sql`delete from ${sql.table("km." + table)} x where x.tenant_id=${tenant}
      and x.page_id in ${leaves} and ${missing(table)}`);

  const gone = sql`(select c.id from km.conversations c where c.tenant_id=${tenant} and c.deleted_at is null
    and not exists(select from km_restore.conversations s where s.id=c.id))`;
  await sql`insert into km.departed_access(tenant_id,id,ruled,content)
    select ${tenant}::uuid,c.id,true,${accessOf(tenant, "c.id")} from ${gone} c ${remembered}`.execute(
    tx,
  );
  for (const table of [
    "channel_confirmations",
    "channel_threads",
    "conversation_attachments",
    "conversation_exports",
    "conversation_shares",
  ])
    await run(sql`delete from ${sql.table("km." + table)} x
      where x.tenant_id=${tenant} and x.conversation_id in ${gone}`);
  await run(sql`delete from km.conversation_turns x where x.tenant_id=${tenant} and ${missing("conversation_turns")}
    and not exists(select from km.conversations c where (c.tenant_id,c.id)=(x.tenant_id,x.conversation_id) and c.deleted_at is not null)`);
  await run(
    sql`delete from km.conversations x where x.tenant_id=${tenant} and x.id in ${gone}`,
  );

  await run(
    sql`delete from km.wiki_templates x where x.tenant_id=${tenant} and ${missing("wiki_templates")}`,
  );
  // What was erased for good left its place behind, below something that leaves.
  await sql`with recursive climb as (
      select r.id,r.parent_id above from km.identity_resources r join km_restore.leaving l on l.id=r.parent_id
        where r.tenant_id=${tenant} and not exists(select from km_restore.leaving o where o.id=r.id)
      union select c.id,r.parent_id from climb c join km_restore.leaving l on l.id=c.above
        join km.identity_resources r on r.tenant_id=${tenant} and r.id=c.above
    ) update km.identity_resources r set parent_id=c.above from climb c
      where r.tenant_id=${tenant} and r.id=c.id and c.above is not null
        and not exists(select from km_restore.leaving l where l.id=c.above)`.execute(
    tx,
  );
  await sql`insert into km_restore.leaving with recursive below as (
      select r.id from km.identity_resources r join km_restore.leaving l on l.id=r.parent_id where r.tenant_id=${tenant}
      union select r.id from km.identity_resources r join below b on b.id=r.parent_id where r.tenant_id=${tenant}
    ) select id from below where not exists(select from km_restore.leaving l where l.id=below.id)`.execute(
    tx,
  );
  await run(sql`delete from km.identity_grants x where x.tenant_id=${tenant}
    and x.resource_id in (select id from km_restore.leaving)`);
  for (const table of ["ingest_restricted_files", "ingest_origin_denials"])
    await run(sql`delete from ${sql.table("km." + table)} x where x.tenant_id=${tenant}
      and x.page_id in (select id from km_restore.leaving)`);
  for (const table of ["wiki_pages", "wiki_spaces", "identity_resources"])
    await run(sql`delete from ${sql.table("km." + table)} x where x.tenant_id=${tenant}
      and x.id in (select id from km_restore.leaving)`);

  // Before the new rows, so two do not claim the same single place.
  await run(sql`update km.editor_publications x set withdrawn_at=s.withdrawn_at from km_restore.editor_publications s
    where x.tenant_id=${tenant} and (x.page_id,x.id)=(s.page_id,s.id) and s.withdrawn_at is not null
      and x.withdrawn_at is distinct from s.withdrawn_at`);
  await run(sql`update km.knowledge_gaps x set page_id=null from km_restore.knowledge_gaps s
    where x.tenant_id=${tenant} and x.id=s.id and x.page_id is distinct from s.page_id`);
  await run(sql`delete from km.knowledge_marks x where x.tenant_id=${tenant} and x.page_id in ${leaves}
    and exists(select from km_restore.knowledge_marks s where s.id=x.id
      and (s.state,s.page_id,s.other_id) is distinct from (x.state,x.page_id,x.other_id))`);
  // The same two pages may have been marked again since.
  await run(sql`delete from km.knowledge_marks x where x.tenant_id=${tenant} and x.state='conflict'
    and exists(select from km_restore.knowledge_marks s where s.state='conflict' and s.id<>x.id
      and least(s.page_id,s.other_id)=least(x.page_id,x.other_id) and greatest(s.page_id,s.other_id)=greatest(x.page_id,x.other_id))`);
  for (const table of comes) {
    const list = columns.get(table)!;
    const target = sql.table("km." + table);
    const source = sql.table("km_restore." + table);
    const values = list.filter(({ key }) => !key);
    if (
      tenantTables[table as keyof typeof tenantTables] === "restored" &&
      values.length
    )
      // What did not change is not written again.
      await run(sql`update ${target} x set (${names(values)})=row(${names(values, "s.")}) from ${source} s
        where x.tenant_id=${tenant} and ${same(list, "x", "s")}
          and row(${names(values, "x.")}) is distinct from row(${names(values, "s.")})`);
    await run(sql`insert into ${target}(${names(list)}) overriding system value
      select ${names(list, "s.")} from ${source} s
      where not exists(select from ${target} x where x.tenant_id=${tenant} and ${same(list, "x", "s")})`);
  }
  // Published pages whose search has to be prepared again.
  await run(sql`delete from km.ingest_jobs j where j.tenant_id=${tenant} and j.status='queued'
    and not exists(select from km.wiki_pages p where (p.tenant_id,p.id)=(j.tenant_id,j.page_id))`);
  await run(sql`insert into km.ingest_jobs(tenant_id,id,page_id,publication_id,kind)
    select p.tenant_id,gen_random_uuid(),p.page_id,p.id,'reprocess' from km.editor_publications p
    where p.tenant_id=${tenant} and p.withdrawn_at is null and p.page_id in ${leaves}
      and not exists(select from km.ingest_generations g where (g.tenant_id,g.page_id,g.publication_id)=(p.tenant_id,p.page_id,p.id))`);
  await sql`delete from km.departed_access d where d.tenant_id=${tenant}
    and (exists(select from km.identity_resources r where (r.tenant_id,r.id)=(d.tenant_id,d.id))
      or exists(select from km.conversations c where (c.tenant_id,c.id)=(d.tenant_id,d.id)))`.execute(
    tx,
  );
  // Whoever entered while this waited.
  await run(sql`update km.session_families set revoked_at=clock_timestamp()
    where tenant_id=${tenant} and revoked_at is null`);
  await sql`update km.organizations set policy_epoch=policy_epoch+1 where tenant_id=${tenant}`.execute(
    tx,
  );
  return { rows, files: files.map(({ id }) => id) };
}

// The files that the present installation no longer has.
async function bringFiles(
  database: MaintenanceDatabase,
  { id: job, backup: backupId, tenant }: Asked & { id: string },
  report: Progress,
) {
  const { rows } = await sql<{ id: string; size: string }>`
    select id,object_size size from km_restore.wiki_attachments a where object_size is not null
      and not exists(select from km.wiki_tombstones t where t.tenant_id=${tenant} and t.id=a.id)`.execute(
    database,
  );
  const wanted = new Map<string, string>();
  let bytes = 0;
  for (const { id, size } of rows) {
    if (await stat(join(objects, tenant, id)).catch(() => null)) continue;
    wanted.set(`objects/${tenant}/${id}`, id);
    bytes += Number(size);
  }
  const written: string[] = [];
  if (!wanted.size) return;
  await requireSpace(objects, bytes);
  await clearStaged();
  await mkdir(staged, { mode: 0o700 });
  await through(backupId, report, "files", async (name, content) => {
    const id = wanted.get(name);
    if (!id) return false;
    await store(join(staged, id), content);
    written.push(id);
    return true;
  });
  const { rows: needed } = await sql<{ id: string }>`
    select id from km_restore.wiki_attachments where id=any(${[...wanted.values()]}::uuid[])
      and sha256<>repeat('0',64) and scan_state='clean'`.execute(database);
  if (needed.some(({ id }) => !written.includes(id)))
    throw new Failure("missing_file");
  await mkdir(join(objects, tenant), { recursive: true, mode: 0o700 });
  // From here on they are erased if no attachment uses them, also after a stop.
  await sql`update km.company_restores set leaving=${written}::uuid[] where id=${job}`.execute(
    database,
  );
  for (const id of written)
    await rename(join(staged, id), join(objects, tenant, id));
}

async function safety(
  database: MaintenanceDatabase,
  job: string,
  report: Progress,
) {
  const id = randomUUID();
  await sql`update km.company_restores set copying=${id} where id=${job}`.execute(
    database,
  );
  const made = await backup(database, id, (stage, done, total) =>
    report("safety_" + stage, done, total),
  );
  await database.transaction().execute(async (tx) => {
    await sql`insert into km.maintenance_jobs(id,kind,state,origin,finished_at)
      values(${id},'backup','done','restore',clock_timestamp())`.execute(tx);
    await sql`insert into km.backups(id,taken_at,verified_at,size_bytes,objects,migration,duration_ms,keep)
      values(${id},${made.takenAt}::timestamptz,clock_timestamp(),${made.size},${made.objects},
        ${made.migration},${made.duration},true)`.execute(tx);
    await sql`update km.company_restores set safety_id=${id},copying=null where id=${job}`.execute(
      tx,
    );
  });
  return { id, takenAt: made.takenAt };
}

const waits = 10000;
export async function restoreCompany(
  database: MaintenanceDatabase,
  job: Asked & { id: string },
  report: Progress,
) {
  const { tenant } = job;
  const columns = await layout(database);
  const source = await opened(database, job.backup, report);
  try {
    await prepare(database, source, tenant, columns, report);
    await bringFiles(database, job, report);
    // Everything that can be decided with people working.
    await report("rehearsing");
    await attempt(database, tenant, columns, null);
    const copy = await safety(database, job.id, report);
    await report("changing");
    for (let tries = 0; ; tries++)
      try {
        await attempt(database, tenant, columns, {
          job: job.id,
          since: copy.takenAt,
        });
        break;
      } catch (error) {
        // Someone of the organization held it for too long, or crossed it.
        const code = String((error as { code?: string }).code ?? "");
        if (!["55P03", "40P01"].includes(code) || tries >= 5) throw error;
      }
  } finally {
    // The change has already ended or not. What fails here is done later.
    await clearStaged().catch(() => {});
    await clearPrepared(database).catch(() => {});
    await source.destroy().catch(() => {});
    await tidyRestores(database).catch(() => {});
  }
}

async function attempt(
  database: MaintenanceDatabase,
  tenant: string,
  columns: Map<string, Column[]>,
  done: { job: string; since: string } | null,
) {
  await database.transaction().execute(async (tx) => {
    await sql`select set_config('lock_timeout',${String(waits)},true)`.execute(
      tx,
    );
    let started = 0;
    if (done) {
      // In the order of every request: the session, the content, the company.
      // From here to the end, the requests of this organization wait.
      await sql`update km.session_families set revoked_at=clock_timestamp()
        where tenant_id=${tenant} and revoked_at is null`.execute(tx);
      started = Date.now();
      await sql`select pg_advisory_xact_lock(71189004,hashtext(${tenant}))`.execute(
        tx,
      );
      await sql`select from km.organizations where tenant_id=${tenant} for update`.execute(
        tx,
      );
    }
    await settle(tx, tenant);
    await place(tx, tenant, columns);
    if (!done) {
      // What was left out stays out. The rest is decided again in the change.
      await sql`drop table km_restore.kept_pages,km_restore.kept_spaces,km_restore.places,km_restore.arrivals`.execute(
        tx,
      );
      return;
    }
    // What was written after the safety copy, which undoing does not bring.
    const { rows: late } = await sql<{ n: number }>`select (
          (select count(*) from km.wiki_pages where tenant_id=${tenant} and updated_at>${done.since}::timestamptz)
          +(select count(*) from km.conversation_turns where tenant_id=${tenant} and created_at>${done.since}::timestamptz))::int n`.execute(
      tx,
    );
    const { rows, files } = await change(tx, tenant, columns);
    await sql`insert into km.identity_audit(tenant_id,actor_id,action,outcome,resource_id)
        values(${tenant},null,'company.restore','success',null)`.execute(tx);
    await sql`update km.company_restores set done_at=clock_timestamp(),pause_ms=${Date.now() - started},
        changed_rows=${rows},late_changes=${late[0]!.n},held=(select count(*) from km_restore.held),
        leaving=coalesce(leaving,'{}')||${files}::uuid[] where id=${done.job}`.execute(
      tx,
    );
    // In the same instant, so a stop after it never repeats the change.
    await sql`update km.maintenance_jobs set state='done',stage=null,finished_at=clock_timestamp()
        where id=${done.job}`.execute(tx);
  });
}

// Nothing here is part of the change, so it is repeated until it works.
export async function tidyRestores(database: MaintenanceDatabase) {
  // Only the last change of each company can be undone.
  await sql`update km.backups b set keep=false where keep
    and exists(select from km.maintenance_jobs j where j.id=b.id and j.origin='restore')
    and not exists(select from km.company_restores r where r.safety_id=b.id and r.done_at is not null
      and not exists(select from km.company_restores n where n.tenant_id=r.tenant_id and n.done_at>r.done_at))`.execute(
    database,
  );
  const { rows: stopped } = await sql<{ id: string; copying: string }>`
    select id,copying from km.company_restores where copying is not null`.execute(
    database,
  );
  for (const { id, copying } of stopped) {
    await discard(copying);
    await rm(backupPath(copying), { force: true });
    await sql`update km.company_restores set copying=null where id=${id}`.execute(
      database,
    );
  }
  const { rows } = await sql<{ id: string; tenant: string; files: string[] }>`
    select id,tenant_id tenant,leaving files from km.company_restores where leaving is not null`.execute(
    database,
  );
  for (const { id, tenant, files } of rows) {
    const { rows: used } = await sql<{
      id: string;
    }>`select id from km.wiki_attachments
      where tenant_id=${tenant} and id=any(${files}::uuid[])`.execute(database);
    const present = new Set(used.map((one) => one.id));
    for (const file of files)
      if (!present.has(file)) await removeObject(tenant, file);
    await sql`update km.company_restores set leaving=null where id=${id}`.execute(
      database,
    );
  }
}
