// The operator turns each connector on and off for one organization while the
// others work. Runs inside scripts/interface-smoke.sh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { client, database, everydayUse, make, summary } from "./continuity.mjs";

const { base, operator, a, b } = JSON.parse(
  readFileSync(process.env.KM_FIXTURE, "utf8"),
);
const project = process.env.COMPOSE_PROJECT_NAME;
const platform = client(base, operator.token);
const person = client(base, a.token);
const other = client(base, b.token);
const docker = (...parameters) =>
  execFileSync("docker", parameters, { encoding: "utf8" });

// The way out is ready from the start. A stand-in takes its place, so that the
// test does not depend on the internet.
const real = project + "-sources-1";
assert.equal(
  docker("inspect", "-f", "{{.State.Running}}", real).trim(),
  "true",
);
const image = docker("inspect", "-f", "{{.Config.Image}}", real).trim();
docker("stop", real);
docker(
  "run",
  ...["-d", "--rm", "--name", "km-fake-origin"],
  ...["--network", project + "_default", "--network-alias", "sources"],
  ...["-v", process.cwd() + "/scripts/fake-origin.mjs:/origin.mjs:ro"],
  ...[image, "node", "/origin.mjs"],
);
const requests = (name = "") =>
  docker("logs", "km-fake-origin")
    .split("\n")
    .filter((line) => line.includes(name) && line).length;
const refuse = (name) =>
  docker(
    ...["exec", "km-fake-origin", "node", "-e"],
    `fetch("http://127.0.0.1:3080/test",{method:"POST",body:${JSON.stringify(JSON.stringify({ refuse: name }))}})`,
  );

const set = (tenant, provider, enabled, options) =>
  platform(
    "PUT",
    `/platform/tenants/${tenant}/connectors/${provider}`,
    { enabled },
    options,
  );
const overview = () => platform("GET", "/platform/connectors");
const row = async ({ tenant }, provider = "github") =>
  (await overview()).releases.find(
    (release) => release.tenant_id === tenant && release.provider === provider,
  );
const connect = (call, who, name, options, provider = "github") =>
  call(
    "POST",
    "/sources",
    { provider, spaceId: who.space, target: "ensaio/" + name },
    options,
  );
const found = async (call, name) =>
  (
    await call(
      "GET",
      "/search?" +
        new URLSearchParams({ q: "armazem " + name, mode: "lexical" }),
    )
  ).results.some(({ excerpt }) => excerpt.includes("corredor nove"));
async function until(check, expected, label) {
  for (let i = 0; i < 200; i++) {
    if ((await check()) === expected) return;
    await pause(300);
  }
  assert.fail(label);
}
const readNow = ({ tenant }) =>
  database(`update km.ingest_sources set next_sync_at=now()
    where tenant_id='${tenant}' and provider='github'`);
const state = async (call, id) =>
  (await call("GET", "/sources")).sources.find((source) => source.id === id)
    .state;

// Nothing is released: nobody connects and nothing is asked outside.
assert.deepEqual((await person("GET", "/sources")).providers, []);
await connect(person, a, "norte", { status: 404 });
await person("GET", "/platform/connectors", null, { status: 403 });
await person(
  "PUT",
  `/platform/tenants/${a.tenant}/connectors/github`,
  { enabled: true },
  { status: 403 },
);
await set(a.tenant, "slack", true, { status: 404 });
await pause(3000);
assert.equal(requests(), 0);
console.log("sem empresa liberada: nenhuma chamada para fora");

// One connector of one organization.
await set(a.tenant, "github", true);
assert.deepEqual((await person("GET", "/sources")).providers, ["github"]);
assert.deepEqual((await other("GET", "/sources")).providers, []);
await connect(person, a, "norte", { status: 404 }, "drive");
await connect(other, b, "sul", { status: 404 });
await set(b.tenant, "github", true);
const mine = await connect(person, a, "norte");
await connect(other, b, "sul");
await until(() => found(person, "norte"), true, "A was not read");
await until(() => found(other, "sul"), true, "B was not read");
console.log("ligar o GitHub de uma empresa não libera o Drive nem a outra");

const finish = await everydayUse(base, b.token, {
  space: b.space,
  question: b.question,
  answered: ({ citations }) => citations?.length > 0,
});
const listed = await overview();
assert.ok((await row(a)).last_read_at);
assert.doesNotMatch(JSON.stringify(listed), /segredo|armazem|norte|ensaio/i);

await set(a.tenant, "github", false);
assert.equal(await found(person, "norte"), false);
assert.equal(await state(person, mine.id), "disabled");
assert.deepEqual(
  (await person("GET", `/sources/${mine.id}/documents`)).documents,
  [],
);
await pause(1500);
const before = requests("norte");
readNow(a);
readNow(b);
await pause(5000);
assert.equal(requests("norte"), before);
assert.equal(await found(other, "sul"), true);
assert.equal((await row(b)).enabled, true);
console.log("desligar vale na próxima consulta e na próxima leitura");

// It returns only when the origin confirms the access.
refuse("norte");
await set(a.tenant, "github", true);
assert.equal(await found(person, "norte"), false);
await until(
  async () => (await row(a)).problems.join(),
  "not_found",
  "The refusal was not noticed",
);
assert.equal(await found(person, "norte"), false);
assert.equal(await state(person, mine.id), "denied");
refuse(null);
await set(a.tenant, "github", false);
await set(a.tenant, "github", true);
await until(() => found(person, "norte"), true, "A did not return");
assert.deepEqual((await row(a)).problems, []);

// Neither when the space started to require approval while it was off.
const approval = (required) =>
  database(`insert into km.editor_space_policy(tenant_id,space_id,approval_required,retention_days)
    values('${a.tenant}','${a.space}',${required},365)
    on conflict(tenant_id,space_id) do update set approval_required=excluded.approval_required`);
await set(a.tenant, "github", false);
approval(true);
await set(a.tenant, "github", true);
assert.deepEqual((await row(a)).problems, ["approval_required"]);
await pause(5000);
assert.equal(await found(person, "norte"), false);
await set(a.tenant, "github", false);
approval(false);
await set(a.tenant, "github", true);
await until(() => found(person, "norte"), true, "A did not return");
console.log("religar: o conteúdo volta só depois de conferir a origem");

const times = await finish();
console.log("uso da outra empresa durante tudo: " + summary(times));

await make("sources-disable", "ORG=" + a.tenant, "CONNECTOR=github");
assert.equal((await row(a)).enabled, false);
assert.equal(await found(person, "norte"), false);
await make("sources-enable", "ORG=" + a.tenant, "CONNECTOR=github");
assert.equal((await row(a)).enabled, true);
assert.equal(await row(a, "drive"), undefined);
await until(() => found(person, "norte"), true, "A did not return");

// The former list enters once, and what was read stays available.
database(`delete from km.installation_imports where name='sources';
  delete from km.source_releases`);
writeFileSync(
  process.env.KM_AI_DIR + "/sources.env",
  `KM_SOURCE_TENANTS=${a.tenant}\n`,
);
await make("start");
docker("stop", real);
assert.equal(await found(person, "norte"), true);
assert.equal((await row(a, "drive")).enabled, true);
assert.equal((await row(b)).enabled, false);
await set(a.tenant, "drive", false);
await make("start");
docker("stop", real);
assert.equal((await row(a, "drive")).enabled, false);
console.log("comandos make e importação única: mesmo estado da tela");
process.exit();
