// One company goes back to a backup while the other works. Runs inside
// scripts/interface-smoke.sh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { setTimeout as pause } from "node:timers/promises";
import {
  ask,
  client,
  database,
  everydayUse,
  publish,
  summary,
} from "./continuity.mjs";

const { URI } = createRequire(
  new URL("../apps/api/package.json", import.meta.url),
)("otpauth");
const { base, operator, a, b } = JSON.parse(
  readFileSync(process.env.KM_FIXTURE, "utf8"),
);
const service = process.env.COMPOSE_PROJECT_NAME + "-maintenance-1";
const platform = client(base, operator.token);
let person = client(base, a.token);
const other = client(base, b.token);
const docker = (...parameters) =>
  execFileSync("docker", parameters, { encoding: "utf8" }).trim();
async function until(check, label, seconds = 120) {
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
async function signIn({ tenant, email, password, uri }) {
  const enter = () =>
    client(base)("POST", "/sessions", { orgHint: tenant, email, password });
  if (!uri) return client(base, (await enter()).accessToken);
  for (let i = 0; ; i++) {
    const { challenge } = await enter();
    try {
      const { accessToken } = await client(base)("POST", "/mfa/challenge", {
        challenge,
        code: URI.parse(uri).generate(),
      });
      return client(base, accessToken);
    } catch (error) {
      // Each code is accepted once.
      if (i === 3) throw error;
      await pause(10000);
    }
  }
}

// A colleague who will lose the access after the backup.
const role = await person("POST", "/roles", {
  name: "Leitura do ensaio",
  actions: ["content.read", "knowledge.query"],
});
const email = "colega@example.invalid";
const password = randomBytes(18).toString("hex");
const { proof } = await person("POST", "/members", {
  email,
  name: "Colega",
});
await client(base)("POST", "/invitations/accept", { proof, password });
let colleague = await signIn({ tenant: a.tenant, email, password });
const colleagueId = (await colleague("GET", "/me")).id;
const grant = (resourceId, effect = "allow") =>
  person("POST", "/grants", {
    roleId: role.id,
    memberId: colleagueId,
    resourceId,
    effect,
  });

const word = "cedro" + randomBytes(3).toString("hex");
const page = (title, text = "Texto de " + title, space = a.space) =>
  publish(person, space, title, text);
const manual = await page("Manual", `O codigo certo e ${word}.`);
const erased = await page("Apagada");
const closed = await page("Fechada depois");
const open = await page("Aberta");
const withdrawn = await page("Retirada");
await grant(a.space);
await colleague("GET", "/wiki/pages/" + closed);
const attach = (name, target) =>
  person("POST", `/wiki/pages/${target}/attachments`, {
    filename: name,
    contentType: "text/plain",
    data: Buffer.from("Conteudo de " + name).toString("base64"),
  });
const file = await attach("antes.txt", manual);
const comment = async (text, rootId) =>
  (
    await person("POST", `/wiki/pages/${manual}/comments`, {
      text,
      ...(rootId ? { rootId } : {}),
    })
  ).id;
const answered = await comment("Comentario com resposta");
const answer = await comment("Resposta que continua", answered);
const alone = await comment("Comentario sozinho");
async function send(text, name) {
  const bytes = Buffer.from(text);
  const { id } = await person("POST", "/sources/uploads", {
    space: a.space,
    name,
    size: bytes.length,
    modified: text.length,
  });
  await person("POST", `/sources/uploads/${id}/parts?at=0`, bytes);
  await person("POST", `/sources/uploads/${id}/completion`, {});
  await until(
    () =>
      database(`select page_id from km.ingest_chunks
        where tenant_id='${a.tenant}' and content like '%${text}%'`),
    "The file was not prepared",
  );
}
await send("Tabela de precos antiga", "tabela.txt");
const search = async (call, words) =>
  (
    await call(
      "GET",
      "/search?" + new URLSearchParams({ q: words, mode: "lexical" }),
    )
  ).results.length;
await until(() => search(person, word), "The page was not prepared");
const before = await ask(person, a.space, a.question);
assert.equal(before.state, "completed");

const { key } = await platform("POST", "/platform/backups/recovery-key", {});
await platform("POST", "/platform/backups/recovery-key/confirmation", { key });
async function makeBackup() {
  await platform("POST", "/platform/backups", {});
  return until(async () => {
    const { job, backups } = await platform("GET", "/platform/backups");
    assert.notEqual(job?.state, "failed");
    return job?.state === "done" && backups[0].id;
  }, "The backup had no end");
}
const backup = await makeBackup();

// What happens after the backup.
const change = async (target, content) => {
  const now = await person("GET", "/wiki/pages/" + target);
  await person("PATCH", "/wiki/pages/" + target, {
    revision: now.revision,
    title: now.title,
    content,
  });
};
await change(manual, "Texto estragado.");
await person("DELETE", `/wiki/pages/${manual}/attachments/${file.id}`);
for (const id of [answered, alone])
  await person("DELETE", `/wiki/pages/${manual}/comments/${id}`);
await person("DELETE", "/wiki/pages/" + erased);
await person("POST", `/wiki/trash/${erased}/purge`, {
  kind: "page",
  confirm: erased,
});
await person("DELETE", "/wiki/pages/" + open);
await send("Tabela de precos nova", "tabela.txt");
const late = await page("Criada depois");
await attach("depois.txt", late);
await ask(person, a.space, "Pergunta feita depois?");
await grant(closed, "deny");
await person("DELETE", `/editor/pages/${withdrawn}/publication`, {
  expectedRevision: (await person("GET", "/wiki/pages/" + withdrawn)).revision,
});
// Erased for good inside what will leave.
const { id: room } = await person("POST", "/wiki/spaces", { title: "Depois" });
const inside = await page("Apagada dentro", "Texto", room);
await person("DELETE", "/wiki/pages/" + inside);
await person("POST", `/wiki/trash/${inside}/purge`, {
  kind: "page",
  confirm: inside,
});

// Only the operator, by the name of the company, and in numbers.
const target = { company: a.tenant, backup };
await person("GET", "/platform/restores", null, { status: 403 });
await person("POST", "/platform/restores/preview", target, { status: 403 });
await person(
  "POST",
  "/platform/restores",
  { ...target, name: "Primeira" },
  { status: 403 },
);
const preview = await platform("POST", "/platform/restores/preview", target);
assert.deepEqual(Object.keys(preview).sort(), [
  "files_sent",
  "name",
  "pages_changed",
  "pages_created",
  "pause_seconds",
  "questions",
  "taken_at",
]);
assert.deepEqual(
  [preview.name, preview.pages_created, preview.files_sent, preview.questions],
  ["Primeira", 1, 1, 1],
);
assert.ok(preview.pages_changed >= 1 && preview.pause_seconds >= 1);
await platform(
  "POST",
  "/platform/restores",
  { ...target, name: "Segunda" },
  { status: 409 },
);
database(`update km.session_families set step_until=now()-interval '1 minute'
  where tenant_id='${operator.tenant}'`);
await platform(
  "POST",
  "/platform/restores",
  { ...target, name: "Primeira" },
  { status: 403 },
);
confirmed();

// Everything of a company, to compare. Queues and sessions move by themselves.
const tables =
  database(`select c.relname from pg_class c where relnamespace='km'::regnamespace and relkind='r'
  and exists(select from pg_attribute t where t.attrelid=c.oid and t.attname='tenant_id' and not t.attisdropped)
  and c.relname not in ('session_families','identity_limits','maintenance_jobs','company_restores','identity_audit',
    'worker_jobs','worker_attempts','ingest_signals','knowledge_uploads','ingest_jobs','knowledge_usage_daily',
    'conversations','conversation_turns','organizations','ingest_tenants','knowledge_model_budget')
  order by 1`).split("\n");
const picture = (tenant) =>
  database(
    tables
      .map(
        (table) =>
          `select '${table} '||count(*)||' '||coalesce(md5(string_agg(t::text,'' order by t::text)),'') from km.${table} t where tenant_id='${tenant}'`,
      )
      .join(" union all ") + " order by 1",
  );
const restores = async () =>
  (await platform("GET", "/platform/restores")).restores;
const finished = async (job) =>
  until(async () => {
    const found = (await restores()).find(({ id }) => id === job);
    return ["done", "failed"].includes(found.state) && found;
  }, "The restoration had no end");
const go = async (chosen = backup) =>
  (
    await platform("POST", "/platform/restores", {
      ...target,
      backup: chosen,
      name: "Primeira",
    })
  ).job;

// A failure in any step leaves the company as it was, with its sessions.
const former = picture(a.tenant);
const intact = async (label) => {
  assert.equal(picture(a.tenant), former, label);
  await person("GET", "/me");
};
database(
  "create table km.tabela_nova(tenant_id uuid not null references km.organizations, id uuid)",
);
assert.equal((await finished(await go())).problem, "unknown_table");
database("drop table km.tabela_nova");
await intact("unknown table");
// The change itself breaks near its end.
database(`create function km.quebra() returns trigger language plpgsql as $f$
    begin raise exception 'quebra'; end $f$;
  create trigger quebra before update of policy_epoch on km.organizations
    for each row when (session_user='km_maintenance') execute function km.quebra()`);
assert.equal((await finished(await go())).problem, "unexpected");
database("drop trigger quebra on km.organizations; drop function km.quebra()");
await intact("broken change");
const stopped = await go();
await until(
  async () => (await restores())[0].state === "running",
  "The restoration did not start",
);
docker("kill", service);
docker("start", service);
assert.equal((await finished(stopped)).problem, "interrupted");
await intact("stopped service");
assert.equal(
  database("select count(*) from pg_tables where schemaname='km_restore'"),
  "0",
);
console.log("falha em qualquer etapa: a empresa continua como estava");

const others = picture(b.tenant);
const finish = await everydayUse(base, b.token, {
  space: b.space,
  question: b.question,
  answered: ({ citations }) => citations?.length > 0,
});
const done = await finished(await go());
assert.equal(done.state, "done", done.problem);
console.log(
  `empresa de volta; só ela esperou, por ${done.pause_ms} ms; estimado ${preview.pause_seconds} s`,
);

// Everyone of the company enters again, and only of it.
await person("GET", "/me", null, { status: 401 });
await platform("GET", "/me");
person = await signIn(a);
colleague = await signIn({ tenant: a.tenant, email, password });
assert.match(
  (await person("GET", "/wiki/pages/" + manual)).content,
  new RegExp(word),
);
await person("GET", "/wiki/pages/" + open);
for (const gone of [erased, late])
  await person("GET", "/wiki/pages/" + gone, null, { status: 404 });
// The file erased by itself does not come back. The other version does.
assert.deepEqual(await person("GET", `/wiki/pages/${manual}/attachments`), []);
// Nor does the text of a comment that its author deleted.
assert.deepEqual(
  (await person("GET", `/wiki/pages/${manual}/comments`)).map(
    ({ id, body, deleted }) => [id, body, deleted],
  ),
  [
    [answered, "", true],
    [answer, "Resposta que continua", false],
  ],
);
await until(() => search(person, word), "The former text does not answer");
assert.ok((await search(person, "precos antiga")) > 0);
assert.equal(await search(person, "precos nova"), 0);
assert.equal((await ask(person, a.space, a.question)).state, "completed");
await colleague("GET", "/wiki/pages/" + closed, null, { status: 404 });
await colleague("GET", "/wiki/pages/" + manual);
console.log("conteúdo da data; apagado de vez e permissão retirada não voltam");
const orphans = () => {
  const known = new Set(
    database(
      `select id from km.wiki_attachments where tenant_id='${a.tenant}'`,
    ).split("\n"),
  );
  return docker("exec", service, "ls", "/var/lib/km/objects/" + a.tenant)
    .split("\n")
    .filter((name) => !known.has(name));
};
await until(() => orphans().length === 0, "Files were left over", 15);

// Undoing brings back what was written before the change.
const undo = `/platform/restores/${done.id}/undo`;
await platform("POST", undo, { name: "Segunda" }, { status: 409 });
const { job } = await platform("POST", undo, { name: "Primeira" });
const undone = await finished(job);
assert.equal(undone.state, "done", undone.problem);
person = await signIn(a);
assert.equal(
  (await person("GET", "/wiki/pages/" + manual)).content,
  "Texto estragado.",
);
await person("GET", "/wiki/pages/" + late);
assert.equal(
  (await person("GET", `/wiki/pages/${late}/attachments`)).length,
  1,
);
await person("GET", "/wiki/pages/" + erased, null, { status: 404 });
await until(
  () => search(person, "precos nova"),
  "The newer file does not answer",
);
assert.ok((await finished(done.id)).undoable === false);
assert.equal(
  database(`select count(*) from km.editor_publications
    where page_id='${withdrawn}' and withdrawn_at is null`),
  "0",
);

// Someone loses an access, and what it was about leaves and comes back with an
// older backup.
const newer = await makeBackup();
await grant(late, "deny");
for (const chosen of [backup, newer]) {
  const change = await finished(await go(chosen));
  assert.equal(change.state, "done", change.problem);
}
colleague = await signIn({ tenant: a.tenant, email, password });
await colleague("GET", "/wiki/pages/" + late, null, { status: 404 });
await colleague("GET", "/wiki/pages/" + manual);
console.log("acesso retirado continua retirado depois de duas voltas");
console.log(`desfeito, com ${undone.pause_ms} ms de espera`);

const times = await finish();
assert.equal(picture(b.tenant), others);
await other("GET", "/me");
console.log("a outra empresa: mesmos dados e mesmas sessões");
console.log("uso da outra empresa durante tudo: " + summary(times));
process.exit();
