// A backup tested in a separate place, and pages and files given back to the
// company they belong to. Runs inside scripts/interface-smoke.sh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import {
  client,
  database,
  everydayUse,
  publish,
  summary,
} from "./continuity.mjs";

const { base, operator, a, b } = JSON.parse(
  readFileSync(process.env.KM_FIXTURE, "utf8"),
);
const project = process.env.COMPOSE_PROJECT_NAME;
const files = process.env.KM_AI_DIR + "/backups/files";
const service = project + "-maintenance-1";
const platform = client(base, operator.token);
const person = client(base, a.token);
const other = client(base, b.token);
const docker = (...parameters) =>
  execFileSync("docker", parameters, { encoding: "utf8" }).trim();
const overview = () => platform("GET", "/platform/backups");
async function until(check, label, seconds = 90) {
  for (let i = 0; i < seconds * 4; i++) {
    const result = await check();
    if (result) return result;
    await pause(250);
  }
  assert.fail(label);
}
const confirmed = () =>
  database(
    "update km.session_families set step_until=now()+interval '1 hour' where step_until is not null",
  );
confirmed();

// A colleague with every permission over content, but not an administrator.
const role = await person("POST", "/roles", {
  name: "Colega do ensaio",
  actions: [
    "content.read",
    "content.edit",
    "content.publish",
    "content.acl.manage",
    "knowledge.query",
  ],
});
const email = "colega@example.invalid";
const password = randomBytes(18).toString("hex");
const { proof } = await person("POST", "/members", {
  email,
  name: "Colega",
  roleId: role.id,
});
await client(base)("POST", "/invitations/accept", { proof, password });
const { accessToken } = await client(base)("POST", "/sessions", {
  orgHint: a.tenant,
  email,
  password,
});
const colleague = client(base, accessToken);
const colleagueId = (await colleague("GET", "/me")).id;

const word = "zimbro" + randomBytes(3).toString("hex");
const page = (title, text = "Texto de " + title) =>
  publish(person, a.space, title, text);
const manual = await page("Manual", `O codigo antigo e ${word}.`);
const erased = await page("Apagada");
const trashed = await page("Na lixeira");
const restricted = await page("Reservada");
const lost = await page("Sem acesso depois");
const secret = await publish(other, b.space, "Sigilo da Segunda", "Nada");
const attach = (name) =>
  person("POST", `/wiki/pages/${manual}/attachments`, {
    filename: name,
    contentType: "text/plain",
    data: Buffer.from("Conteudo de " + name).toString("base64"),
  });
assert.equal((await attach("fica.txt")).scanState, "clean");
const removed = await attach("sai.txt");
const bytes = Buffer.from("Uma nota enviada como arquivo.");
const { id: sending } = await person("POST", "/sources/uploads", {
  space: a.space,
  name: "nota.txt",
  size: bytes.length,
  modified: 1,
});
await person("POST", `/sources/uploads/${sending}/parts?at=0`, bytes);
await person("POST", `/sources/uploads/${sending}/completion`, {});
const note = await until(
  () =>
    database(`select p.id from km.wiki_pages p join km.wiki_attachments f
      on (f.tenant_id,f.page_id)=(p.tenant_id,p.id)
      where p.tenant_id='${a.tenant}' and p.source_id is not null
        and f.filename='nota.txt' and p.content like '%nota enviada%'`),
  "The file was not prepared",
);

const { key } = await platform("POST", "/platform/backups/recovery-key", {});
await platform("POST", "/platform/backups/recovery-key/confirmation", { key });
await platform("POST", "/platform/backups", {});
const backup = await until(async () => {
  const { job, backups } = await overview();
  assert.notEqual(job?.state, "failed");
  return job?.state === "done" && backups[0].id;
}, "The backup had no end");

// Life goes on after the backup.
const purge = async (target) => {
  await person("DELETE", "/wiki/pages/" + target);
  await person("POST", `/wiki/trash/${target}/purge`, {
    kind: "page",
    confirm: target,
  });
};
await purge(erased);
await person("DELETE", "/wiki/pages/" + trashed);
await person("DELETE", `/wiki/pages/${manual}/attachments/${removed.id}`);
const deny = (memberId, resourceId) =>
  person("POST", "/grants", {
    roleId: role.id,
    memberId,
    resourceId,
    effect: "deny",
  });
await deny(colleagueId, restricted);
await deny(a.member, lost);
assert.equal(
  database(`select count(*) from km.wiki_tombstones
    where id in ('${erased}','${removed.id}')`),
  "2",
);
console.log("página e anexo apagados de vez deixam registro");

const finish = await everydayUse(base, b.token, {
  space: b.space,
  question: b.question,
  answered: ({ citations }) => citations?.length > 0,
});
const counts = () =>
  database(`select (select count(*) from km.wiki_pages),
    (select count(*) from km.wiki_attachments),
    (select count(*) from km.organizations),
    (select count(*) from km.session_families)`);

async function tested(id) {
  await platform("POST", `/platform/backups/${id}/test`, {});
  return until(async () => {
    const { backups, tests } = await overview();
    const row = backups.find((one) => one.id === id);
    return !tests.length && row.tested_at && row;
  }, "The test had no end");
}
await person("POST", `/platform/backups/${backup}/test`, {}, { status: 403 });
const before = counts();
const started = Date.now();
assert.equal((await tested(backup)).test_problem, null);
console.log(`backup testado em ${Date.now() - started} ms`);
assert.equal(counts(), before);
const areas = () =>
  docker(
    ...["exec", project + "-rehearsal-1", "psql", "-XAtqU", "km_bootstrap"],
    ...["-d", "postgres", "-c"],
    "select count(*) from pg_database where datname='area'",
  );
assert.equal(areas(), "0");
assert.equal(
  docker("exec", service, "sh", "-c", "ls -A /var/lib/km-maintenance | wc -l"),
  "0",
);

// Copies that are not the present one: damaged, and of the earlier version.
const register = (id, migration) => {
  database(`insert into km.maintenance_jobs(id,kind,state,origin,finished_at)
    values('${id}','backup','done','command',now())`);
  database(`insert into km.backups(id,taken_at,verified_at,size_bytes,objects,migration,duration_ms)
    values('${id}',now()-interval '1 day',now(),1,0,${migration},1)`);
};
const damaged = randomUUID();
register(damaged, 56);
const altered = readFileSync(`${files}/${backup}.kmbackup`);
altered[Math.floor(altered.length / 2)] ^= 1;
writeFileSync(`${files}/${damaged}.kmbackup`, altered, { mode: 0o644 });
assert.equal((await tested(damaged)).test_problem, "corrupted");

const former = randomUUID();
register(former, 55);
docker(
  ...["exec", "-w", "/app/worker", "-e", "KM_SCHEMA_PATH=/tmp/former"],
  ...[service, "node", "--input-type=module", "-e"],
  `import { execFileSync } from "node:child_process";
   import { cpSync, readFileSync, writeFileSync } from "node:fs";
   import { Readable } from "node:stream";
   import { writeArchive } from "@km/foundation";
   import { encrypt, installationRecipient, migrate } from "./dist/maintenance/tools.js";
   cpSync("/app/infra", "/tmp/former", { recursive: true });
   const script = "/tmp/former/migrate.sql";
   const text = readFileSync(script, "utf8");
   const from = text.indexOf("SELECT EXISTS (SELECT FROM km.migrations WHERE version=56)");
   if (from < 0) throw new Error("No version 56");
   writeFileSync(script, text.slice(0, from) + "COMMIT;\\n");
   const at = ["-h", "rehearsal", "-U", "km_bootstrap"];
   const env = { ...process.env, PGPASSWORD: process.env.KM_MAINTENANCE_PASSWORD };
   const psql = (name, sql) => execFileSync("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1", ...at, "-d", name, "-c", sql], { env });
   psql("postgres", "create database former template template0");
   await migrate("rehearsal", "km_bootstrap", "former");
   psql("former", "insert into km.organizations(tenant_id,name) values(gen_random_uuid(),'Antiga')");
   const dump = execFileSync("pg_dump", ["-Fc", ...at, "former"], { env, maxBuffer: 2 ** 28 });
   psql("postgres", "drop database former");
   await encrypt(writeArchive(
     { format: 3, id: "${former}", takenAt: new Date().toISOString(), migration: 55 },
     (async function* () {
       yield { name: "database.dump", size: dump.length, content: Readable.from([dump]) };
     })()), [await installationRecipient()], "/km-backups/${former}.kmbackup");`,
);
assert.equal((await tested(former)).test_problem, null);
console.log("cópia danificada é apontada; a da versão anterior é atualizada");

docker("stop", project + "-rehearsal-1");
assert.equal((await tested(backup)).test_problem, "area_down");
docker("start", project + "-rehearsal-1");
await until(
  async () => (await tested(backup)).test_problem === null,
  "The separate place did not come back",
);

// Only an administrator, only the own company, only what is still allowed.
await colleague("GET", "/recovery", null, { status: 403 });
await person(
  "POST",
  "/recovery/catalogs",
  { backup: randomUUID() },
  {
    status: 404,
  },
);
docker("stop", service);
const { id: catalog } = await person("POST", "/recovery/catalogs", { backup });
assert.equal(
  (await person("POST", "/recovery/catalogs", { backup })).id,
  catalog,
);
const busy = await person(
  "POST",
  "/recovery/catalogs",
  { backup: former },
  { status: 409 },
);
assert.equal(busy.code, "recovery_busy");
docker("start", service);
const opened = (call) =>
  until(async () => {
    const { catalog: now } = await call("GET", "/recovery");
    assert.notEqual(now.state, "failed", now.problem);
    return now.state === "ready" && now.id;
  }, "The backup was not opened");
await opened(person);
const listing = await person("GET", "/recovery/catalogs/" + catalog);
const titles = listing.items.map(({ title }) => title);
for (const title of ["Manual", "Na lixeira", "Reservada", "Portaria"])
  assert.ok(titles.includes(title), title);
assert.ok(
  listing.items.some(
    ({ page_id, kind }) => page_id === note && kind === "file",
  ),
);
assert.ok(listing.items.every(({ updated_at }) => Date.parse(updated_at)));
assert.doesNotMatch(
  JSON.stringify(listing),
  /Apagada|Sem acesso depois|Segunda|Sigilo/,
);
// What is of another company, erased, not allowed or invented looks the same.
const copies = `/recovery/catalogs/${catalog}/copies`;
const refusals = [];
for (const target of [secret, erased, lost, randomUUID()])
  refusals.push(
    JSON.stringify(
      await person("POST", copies, { pages: [target] }, { status: 404 }),
    ),
  );
assert.equal(new Set(refusals).size, 1);
await other("GET", "/recovery/catalogs/" + catalog, null, { status: 404 });
await other("POST", copies, { pages: [manual] }, { status: 404 });
await other("POST", "/recovery/catalogs", { backup });
await opened(other);
assert.doesNotMatch(
  JSON.stringify(await other("GET", "/recovery")),
  /Manual|Primeira/,
);
console.log("lista só o que é da empresa, existe e a pessoa ainda administra");

// The same request, at once and later, is one copy of each.
const originals = await person("GET", "/wiki/pages/" + manual);
const pages = [manual, trashed, restricted, note];
const usedFiles = () =>
  docker(
    "exec",
    service,
    "sh",
    "-c",
    `ls /var/lib/km/objects/${a.tenant} | wc -l`,
  );
await Promise.all([1, 2, 3].map(() => person("POST", copies, { pages })));
const finished = () =>
  until(async () => {
    const { copies: now } = await person("GET", "/recovery");
    return (
      now.length === pages.length &&
      now.every(({ state }) => ["done", "failed"].includes(state)) &&
      now
    );
  }, "The items did not come back");
const made = await finished();
assert.deepEqual(
  made.map(({ problem }) => problem),
  pages.map(() => null),
);
const stored = usedFiles();
await person("POST", copies, { pages });
const { id: again } = await person("POST", "/recovery/catalogs", { backup });
await opened(person);
await person("POST", `/recovery/catalogs/${again}/copies`, { pages });
await until(
  () =>
    database(
      "select count(*) from km.maintenance_jobs where state in ('queued','running')",
    ) === "0",
  "The queue did not end",
);
await pause(3000);
assert.equal(
  database(`select count(*) from km.wiki_pages
    where tenant_id='${a.tenant}' and title like '%(recuperado de %'`),
  String(pages.length),
);
assert.equal(usedFiles(), stored);
console.log("repetir o pedido não duplica páginas nem arquivos");

const copyOf = (title) =>
  made.find((one) => one.title.startsWith(title)).copy_page_id;
const copy = await person("GET", "/wiki/pages/" + copyOf("Manual"));
assert.match(copy.content, new RegExp(word));
assert.deepEqual(await person("GET", "/wiki/pages/" + manual), originals);
const attached = await person("GET", `/wiki/pages/${copy.id}/attachments`);
assert.deepEqual(
  attached.map(({ filename }) => filename),
  ["fica.txt"],
);
const noteCopy = database(`select copy_page_id from km.recovery_copies
  where source_page_id='${note}' and tenant_id='${a.tenant}'`);
assert.match(
  (await person("GET", "/wiki/pages/" + noteCopy)).content,
  /nota enviada/,
);

// Beside the original, everyone with its permissions. In doubt, nobody else.
await colleague("GET", "/wiki/pages/" + copy.id);
for (const title of ["Na lixeira", "Reservada"]) {
  const hidden = copyOf(title);
  assert.equal(made.find((one) => one.copy_page_id === hidden).private, true);
  await person("GET", "/wiki/pages/" + hidden);
  await colleague("GET", "/wiki/pages/" + hidden, null, { status: 404 });
}
assert.doesNotMatch(
  JSON.stringify([
    await colleague("GET", "/wiki/spaces"),
    await colleague("GET", "/wiki/pages"),
  ]),
  /Recuperados do backup|(Na lixeira|Reservada) \(recuperado/,
);
await other("GET", "/wiki/pages/" + copy.id, null, { status: 404 });

// A draft does not answer. Once published, it does.
const found = async (call = person) =>
  (
    await call(
      "GET",
      "/search?" + new URLSearchParams({ q: word, mode: "lexical" }),
    )
  ).results.filter((one) => JSON.stringify(one).includes(copy.id)).length;
assert.equal(await found(), 0);
await person("POST", `/editor/pages/${copy.id}/publication`, {
  expectedRevision: copy.revision,
});
await until(found, "The published copy does not answer");
assert.equal(await found(other), 0);
console.log(
  "cópia em rascunho, com as permissões de agora; publicada, responde",
);

// Erased for good after the request, before the draft.
docker("stop", service);
const late = await page("Apagada durante");
database(`insert into km.recovery_items(tenant_id,catalog_id,page_id,kind,title,space_id,space_title,updated_at)
  values('${a.tenant}','${again}','${late}','page','Apagada durante','${a.space}','Ensaio',now())`);
await person("POST", `/recovery/catalogs/${again}/copies`, { pages: [late] });
await purge(late);
docker("start", service);
await until(
  () =>
    database(`select state||' '||problem from km.recovery_copies
      where source_page_id='${late}'`) === "failed erased",
  "What was erased came back",
);

const audited = database(`select string_agg(distinct action,',' order by action)
  from km.identity_audit where tenant_id='${a.tenant}' and action like 'recovery.%'`);
assert.equal(audited, "recovery.copy,recovery.open,recovery.request");

const times = await finish();
await person("GET", "/me");
console.log("uso da outra empresa durante tudo: " + summary(times));
process.exit();
