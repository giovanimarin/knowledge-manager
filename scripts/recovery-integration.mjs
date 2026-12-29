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
const late = await page("Apagada durante");
const taken = await page("Apagada depois de lida");
const split = await page("Anexo apagado depois");
const stopped = await page("Com parada");
const attach = (name, target = manual) =>
  person("POST", `/wiki/pages/${target}/attachments`, {
    filename: name,
    contentType: "text/plain",
    data: Buffer.from("Conteudo de " + name).toString("base64"),
  });
await attach("parada.txt", stopped);
assert.equal((await attach("fica.txt")).scanState, "clean");
const removed = await attach("sai.txt");
// The same file twice. Only the second is the present one.
let note;
for (const text of ["primeira versao", "nota enviada por ultimo"]) {
  // Longer than what fits in one reading.
  const lines = Array.from(
    { length: 30000 },
    (_, i) => `Item ${i} do inventario`,
  );
  const bytes = Buffer.from([...lines, text].join("\n"));
  const { id: sending } = await person("POST", "/sources/uploads", {
    space: a.space,
    name: "nota.txt",
    size: bytes.length,
    modified: text.length,
  });
  await person("POST", `/sources/uploads/${sending}/parts?at=0`, bytes);
  await person("POST", `/sources/uploads/${sending}/completion`, {});
  note = await until(
    () =>
      database(`select page_id from km.ingest_chunks
        where tenant_id='${a.tenant}' and content like '%${text}%'`),
    "The file was not prepared",
  );
}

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
register(damaged, 59);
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
   writeFileSync(script, text.slice(0, from)
     .replace(/ OR \\(version = 5[6-9] AND checksum <> :'\\w+'\\)/g, "") + "COMMIT;\\n");
   const at = ["-h", "rehearsal", "-U", "km_bootstrap"];
   const psql = (name, sql) => execFileSync("psql", ["-XAtq", "-v", "ON_ERROR_STOP=1", ...at, "-d", name, "-c", sql]);
   psql("postgres", "create database former template template0");
   await migrate("rehearsal", "km_bootstrap", "former");
   psql("former", "insert into km.organizations(tenant_id,name) values(gen_random_uuid(),'Antiga')");
   const dump = execFileSync("pg_dump", ["-Fc", ...at, "former"], { maxBuffer: 2 ** 28 });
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
await colleague("GET", "/backup-items", null, { status: 403 });
await person(
  "POST",
  "/backup-items/catalogs",
  { backup: randomUUID() },
  {
    status: 404,
  },
);
docker("stop", service);
const { id: catalog } = await person("POST", "/backup-items/catalogs", {
  backup,
});
assert.equal(
  (await person("POST", "/backup-items/catalogs", { backup })).id,
  catalog,
);
const busy = await person(
  "POST",
  "/backup-items/catalogs",
  { backup: former },
  { status: 409 },
);
assert.equal(busy.code, "recovery_busy");
docker("start", service);
const opened = (call) =>
  until(async () => {
    const { catalog: now } = await call("GET", "/backup-items");
    assert.notEqual(now.state, "failed", now.problem);
    return now.state === "ready" && now.id;
  }, "The backup was not opened");
await opened(person);
const listing = await person("GET", "/backup-items/catalogs/" + catalog);
const titles = listing.items.map(({ title }) => title);
for (const title of ["Manual", "Na lixeira", "Reservada", "Portaria"])
  assert.ok(titles.includes(title), title);
assert.ok(
  listing.items.some(
    ({ page_id, kind }) => page_id === note && kind === "file",
  ),
);
assert.ok(listing.items.every(({ updated_at }) => Date.parse(updated_at)));
for (const title of ["Apagada", "Sem acesso depois", "Sigilo da Segunda"])
  assert.ok(!titles.includes(title), title);
assert.doesNotMatch(JSON.stringify(listing), /Segunda|Sigilo/);
// What is of another company, erased, not allowed or invented looks the same.
const copies = `/backup-items/catalogs/${catalog}/copies`;
const refusals = [];
for (const target of [secret, erased, lost, randomUUID()]) {
  const { correlationId, ...said } = await person(
    "POST",
    copies,
    { pages: [target] },
    { status: 404 },
  );
  assert.ok(correlationId);
  refusals.push(JSON.stringify(said));
}
assert.equal(new Set(refusals).size, 1);
await other("GET", "/backup-items/catalogs/" + catalog, null, { status: 404 });
await other("POST", copies, { pages: [manual] }, { status: 404 });
await other("POST", "/backup-items/catalogs", { backup });
await opened(other);
assert.doesNotMatch(
  JSON.stringify(await other("GET", "/backup-items")),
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
    const { copies: now } = await person("GET", "/backup-items");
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
const { id: again } = await person("POST", "/backup-items/catalogs", {
  backup,
});
await opened(person);
await person("POST", `/backup-items/catalogs/${again}/copies`, { pages });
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
assert.equal(
  (await person("GET", `/wiki/pages/${noteCopy}/attachments`)).length,
  1,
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
const found = async (words, target, call = person) =>
  (
    await call(
      "GET",
      "/search?" + new URLSearchParams({ q: words, mode: "lexical" }),
    )
  ).results.filter((one) => JSON.stringify(one).includes(target)).length;
for (const [words, target, original] of [
  [word, copy.id, manual],
  ["nota enviada por ultimo", noteCopy, note],
]) {
  // The search shows equal texts once. The original leaves, so that only the
  // copy can answer.
  database(`update km.editor_publications set withdrawn_at=now()
    where tenant_id='${a.tenant}' and page_id='${original}' and withdrawn_at is null`);
  assert.equal(await found(words, target), 0);
  const { revision } = await person("GET", "/wiki/pages/" + target);
  await person("POST", `/editor/pages/${target}/publication`, {
    expectedRevision: revision,
  });
  await until(() => found(words, target), "The published copy does not answer");
}
assert.equal(await found(word, copy.id, other), 0);
console.log(
  "cópia em rascunho, com as permissões de agora; publicada, responde",
);

// The recovered file is out of the default limit. Another one beside it counts.
const besides = await attach("ao lado.txt", noteCopy);
assert.equal(
  database(`select string_agg(km.counted_attachment(tenant_id,page_id,id)::text,',' order by id='${besides.id}')
    from km.wiki_attachments where page_id='${noteCopy}'`),
  "false,true",
);

const laterCopies = `/backup-items/catalogs/${again}/copies`;
const privateGrant = await person(
  "POST",
  "/grants",
  {
    roleId: role.id,
    memberId: colleagueId,
    resourceId: copyOf("Reservada"),
    effect: "allow",
  },
  { status: 409 },
);
assert.equal(privateGrant.code, "private_resource");

// Erased for good after the request, or even after being read, and a file
// erased by itself in the same moment.
docker("stop", service);
await person("POST", laterCopies, { pages: [late, taken, split] });
await purge(late);
await purge(taken);
database(`update km.recovery_copies set state='extracted',payload=jsonb_build_object(
    'title',title,'content','Texto','blocks','[]'::jsonb,'tags','[]'::jsonb,'category',null,'uploaded',false,
    'files',jsonb_build_array(jsonb_build_object('id',gen_random_uuid(),'original','${removed.id}',
      'filename','sai.txt','content_type','text/plain','sha256',repeat('0',64),'size',1)))
  where source_page_id in ('${taken}','${split}')`);
const outcome = (target) =>
  database(`select state||coalesce(' '||problem,'') from km.recovery_copies
    where source_page_id='${target}'`);
await until(
  () => outcome(taken) === "failed erased" && outcome(split) === "done",
  "What was read before being erased had no end",
);
docker("start", service);
await until(
  () => outcome(late) === "failed erased",
  "What was erased came back",
);
const splitCopy = database(
  `select copy_page_id from km.recovery_copies where source_page_id='${split}'`,
);
assert.deepEqual(
  await person("GET", `/wiki/pages/${splitCopy}/attachments`),
  [],
);
assert.doesNotMatch(
  JSON.stringify(await person("GET", "/backup-items")),
  /Apagada/,
);
console.log("apagado depois do pedido, ou depois de lido, não volta");

// The service dies in the middle. It ends later, and no file is left over.
await person("POST", laterCopies, { pages: [stopped] });
await pause(300);
docker("kill", service);
docker("start", service);
await until(() => outcome(stopped) === "done", "It did not go on");
const known = new Set(
  database(
    `select id from km.wiki_attachments where tenant_id='${a.tenant}'`,
  ).split("\n"),
);
assert.deepEqual(
  docker("exec", service, "ls", "/var/lib/km/objects/" + a.tenant)
    .split("\n")
    .filter((name) => !known.has(name)),
  [],
);

// A backup that left while its list was open, and a confirmation that ended.
database(`update km.backups set erased_at=now() where id='${backup}'`);
const gone = await person(
  "POST",
  laterCopies,
  { pages: [a.page] },
  { status: 409 },
);
assert.equal(gone.code, "backup_gone");
assert.equal(outcome(a.page), "");
database(`update km.backups set erased_at=null where id='${backup}'`);
const step = (value) =>
  database(
    `update km.session_families set step_until=now()+interval '${value}' where tenant_id='${a.tenant}' and step_until is not null`,
  );
step("-1 hour");
await person("GET", "/backup-items", null, { status: 403 });
await person("POST", laterCopies, { pages: [manual] }, { status: 403 });
step("1 hour");

const audited = database(`select string_agg(distinct action,',' order by action)
  from km.identity_audit where tenant_id='${a.tenant}' and action like 'recovery.%'`);
assert.equal(audited, "recovery.copy,recovery.open,recovery.request");

const times = await finish();
await person("GET", "/me");
console.log("uso da outra empresa durante tudo: " + summary(times));
process.exit();
