// Runs inside the worker container: node - TENANT MEMBER < this file.
// The member can publish and govern. Everything is undone at the end.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

const { Dependencies, sql, stageDocument, purgeDocuments } =
  await import("/app/worker/node_modules/@km/foundation/dist/index.js");
const { SourceWorker } = await import("/app/worker/dist/sources/worker.js");
const { SourceProblem } = await import("/app/worker/dist/sources/provider.js");
const [tenant, member] = process.argv.slice(2);
const dependencies = new Dependencies();
class Undo extends Error {}

async function undone(work) {
  await dependencies
    .inTenant(tenant, async (tx) => {
      const space = randomUUID();
      const source = randomUUID();
      await sql`insert into km.identity_resources(tenant_id,id,classification)
        values(${tenant},${space},'internal')`.execute(tx);
      await sql`insert into km.wiki_spaces(tenant_id,id,title) values(${tenant},${space},'Ensaio')`.execute(
        tx,
      );
      await sql`insert into km.ingest_sources(tenant_id,id,space_id,title,provider,direct,created_by,target,next_sync_at)
        values(${tenant},${source},${space},'Ensaio','drive',true,${member},'pasta-ensaio',now())`.execute(
        tx,
      );
      const origin = { files: [], readable: true };
      const worker = new SourceWorker(
        { inTenant: (_, run) => run(tx) },
        {
          drive: {
            // As the real one: an unchanged folder is not listed again.
            list: async ({ cursor: seen }) => {
              const cursor = JSON.stringify(origin.files);
              return {
                cursor,
                identity: "pasta-ensaio",
                files: seen === cursor ? null : origin.files,
                skipped: 0,
              };
            },
            read: async () => {
              if (!origin.readable) throw new SourceProblem("unavailable");
              return Buffer.from("texto");
            },
          },
        },
      );
      const row = async () =>
        (
          await sql`select * from km.ingest_sources where id=${source}`.execute(
            tx,
          )
        ).rows[0];
      await work({
        tx,
        space,
        source,
        origin,
        worker,
        row,
        sync: async () => worker.synchronize(tenant, await row()),
        deny: async (resource) => {
          const role = randomUUID();
          await sql`insert into km.identity_roles(tenant_id,id,name,actions)
            values(${tenant},${role},${"Ensaio " + role},array['content.read','content.publish'])`.execute(
            tx,
          );
          await sql`insert into km.identity_grants(tenant_id,id,role_id,member_id,resource_id,effect)
            values(${tenant},${randomUUID()},${role},${member},${resource},'deny')`.execute(
            tx,
          );
        },
        age: (hours) =>
          sql`update km.ingest_sources set synced_at=now()-${hours}::int*interval '1 hour' where id=${source}`.execute(
            tx,
          ),
        leave: (state) =>
          sql`update km.memberships set state=${state} where id=${member}`.execute(
            tx,
          ),
        approval: () =>
          sql`insert into km.editor_space_policy(tenant_id,space_id,approval_required,retention_days)
            values(${tenant},${space},true,365)`.execute(tx),
      });
      throw new Undo();
    })
    .catch((error) => {
      if (!(error instanceof Undo)) throw error;
    });
}

for (const [label, hours, change, expected] of [
  ["em dia", 25, () => {}, "ok"],
  ["quem conectou saiu há pouco", 23, (c) => c.leave("suspended"), "ok"],
  ["quem conectou saiu", 25, (c) => c.leave("suspended"), "denied"],
  ["perdeu a permissão", 25, (c) => c.deny(c.space), "denied"],
  ["só aprovação", 25, (c) => c.approval(), "ok"],
  [
    "aprovação e perda de permissão",
    25,
    async (c) => {
      await c.approval();
      await c.deny(c.space);
    },
    "denied",
  ],
])
  await undone(async (c) => {
    await c.age(hours);
    await change(c);
    await c.worker.hideUnchecked(tenant);
    assert.equal((await c.row()).access_state, expected, label);
  });
console.log("fonte sem responsável sai das respostas depois de 24 horas");

await undone(async (c) => {
  const file = { key: "a", name: "a.txt", version: "1", url: null };
  c.origin.files = [file, { ...file, key: "b", name: "b.txt" }];
  await c.age(25);
  await c.leave("suspended");
  await c.worker.hideUnchecked(tenant);
  await c.leave("active");
  c.origin.readable = false;
  await assert.rejects(c.sync());
  assert.equal((await c.row()).access_state, "denied");
  c.origin.readable = true;
  await c.sync();
  assert.equal((await c.row()).access_state, "ok");
});
console.log("o conteúdo volta só depois de uma leitura confirmada");

await undone(async (c) => {
  const file = { key: "id-antigo", name: "ata.txt", version: "1", url: null };
  c.origin.files = [file];
  await c.sync();
  const { page } = await stageDocument(c.tx, tenant, await c.row(), {
    ...file,
    title: "ata.txt",
    filename: "ata.txt",
    contentType: "text/plain",
    attachment: randomUUID(),
    size: 5,
    sha256: "0".repeat(64),
  });
  await c.deny(page);
  // The restricted file gets another name and a new one takes the old name.
  c.origin.files = [
    { key: "id-0-novo", name: "ata.txt", version: "1", url: null },
    { ...file, name: "folha.txt", version: "2" },
  ];
  await c.sync();
  const { rows } =
    await sql`select remote_key,page_id,title from km.ingest_objects
    where source_id=${c.source} order by remote_key`.execute(c.tx);
  assert.deepEqual(
    rows.map((row) => [row.remote_key, row.page_id, row.title]),
    [
      ["id-0-novo", null, "ata.txt"],
      ["id-antigo", page, "folha.txt"],
    ],
  );
});
console.log("a restrição segue o arquivo, não o nome");

await undone(async (c) => {
  const staged = {
    key: "id-restrito",
    version: "1",
    url: null,
    title: "folha.txt",
    filename: "folha.txt",
    contentType: "text/plain",
    size: 5,
    sha256: "0".repeat(64),
  };
  c.origin.files = [
    { key: staged.key, name: staged.title, version: "1", url: null },
  ];
  await c.sync();
  const first = await stageDocument(c.tx, tenant, await c.row(), {
    ...staged,
    attachment: randomUUID(),
  });
  await c.deny(first.page);
  await purgeDocuments(c.tx, tenant, c.source, null);
  // The folder above is connected later and brings the same file, changed.
  await sql`update km.ingest_sources set target='pasta-acima' where id=${c.source}`.execute(
    c.tx,
  );
  c.origin.files = [
    { key: staged.key, name: staged.title, version: "2", url: null },
  ];
  await c.sync();
  const again = await stageDocument(c.tx, tenant, await c.row(), {
    ...staged,
    version: "2",
    attachment: randomUUID(),
  });
  assert.notEqual(again.page, first.page);
  const { rows } = await sql`select from km.identity_grants
    where resource_id=${again.page} and effect='deny'`.execute(c.tx);
  assert.equal(rows.length, 1);
});
console.log("a restrição volta quando outra pasta traz o mesmo arquivo");

await undone(async (c) => {
  const file = { key: "id-comum", name: "ata.txt", version: "1", url: null };
  c.origin.files = [file];
  await c.sync();
  const other = randomUUID();
  await sql`insert into km.ingest_sources(tenant_id,id,space_id,title,provider,direct,created_by,target,next_sync_at)
    values(${tenant},${other},${c.space},'Pasta acima','drive',true,${member},'pasta-acima',now())`.execute(
    c.tx,
  );
  const holders = async () => {
    const { rows } =
      await sql`select * from km.ingest_sources where id=${other}`.execute(
        c.tx,
      );
    await c.worker.synchronize(tenant, rows[0]);
    return (
      await sql`select source_id from km.ingest_objects where remote_key='id-comum'
      and source_id in(${c.source},${other})`.execute(c.tx)
    ).rows.map((row) => row.source_id);
  };
  assert.deepEqual(await holders(), [c.source]);
  await sql`update km.ingest_sources set access_state='denied' where id=${c.source}`.execute(
    c.tx,
  );
  assert.deepEqual(await holders(), [other]);
});
console.log("duas pastas com o mesmo arquivo guardam uma cópia só");
process.exit(0);
