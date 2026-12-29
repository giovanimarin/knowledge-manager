// The operator turns the local AI on and off for one organization while the
// others work. Runs inside scripts/interface-smoke.sh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { ask, client, database, everydayUse, summary } from "./continuity.mjs";

const { base, operator, a, b } = JSON.parse(
  readFileSync(process.env.KM_FIXTURE, "utf8"),
);
const platform = client(base, operator.token);
const person = client(base, a.token);
const other = client(base, b.token);
const ollama = async (behavior) =>
  (
    await fetch(process.env.KM_OLLAMA_URL + "/test", {
      method: behavior ? "POST" : "GET",
      ...(behavior ? { body: JSON.stringify(behavior) } : {}),
    })
  ).json();
const set = (tenant, enabled, model = "primeiro:1b", options) =>
  platform(
    "PUT",
    `/platform/tenants/${tenant}/local-ai`,
    enabled ? { enabled, model } : { enabled },
    options,
  );
const overview = () => platform("GET", "/platform/local-ai");
const row = async ({ tenant }) =>
  (await overview()).tenants.find(({ tenant_id }) => tenant_id === tenant);
async function settled(who, expected) {
  const seen = [];
  for (let i = 0; i < 300; i++) {
    const { state, ...rest } = (await row(who)) ?? {};
    if (seen.at(-1) !== state) seen.push(state);
    if (["on", "error", "off"].includes(state)) {
      assert.equal(state, expected, JSON.stringify(rest));
      return { ...rest, seen };
    }
    await pause(150);
  }
  assert.fail("The preparation had no end");
}
const written = ({ answer }) => answer?.state === "answered";
async function writes(call, who) {
  // The search by meaning is prepared in the background.
  for (let i = 0; i < 100; i++) {
    if (written(await ask(call, who.space, who.question))) return true;
    await pause(300);
  }
  return false;
}

// Nothing is released: no question reaches the model.
let status = await overview();
assert.equal(status.ollama, "ready");
assert.deepEqual(status.models, ["primeiro:1b", "segundo:1b", "reprovado:1b"]);
assert.deepEqual(status.tenants, []);
assert.equal(written(await ask(person, a.space, a.question)), false);
assert.equal((await ollama()).generate, 0);
console.log("sem empresa liberada: nenhuma pergunta chegou ao modelo");

// Only the operator, and only models that are authorized and present.
await person("GET", "/platform/local-ai", null, { status: 403 });
await person(
  "PUT",
  `/platform/tenants/${a.tenant}/local-ai`,
  { enabled: true, model: "primeiro:1b" },
  { status: 403 },
);
await set(a.tenant, true, "private:7b", { status: 400 });
await set(a.tenant, true, "ausente:1b", { status: 400 });

await set(b.tenant, true);
assert.equal((await settled(b, "on")).answering, "primeiro:1b");
assert.ok(await writes(other, b), "B did not write");
assert.equal(await row(a), undefined);
assert.equal(written(await ask(person, a.space, a.question)), false);

const finish = await everydayUse(base, b.token, {
  space: b.space,
  question: b.question,
  answered: ({ state }) => state === "answered",
});
await set(a.tenant, true);
await set(a.tenant, true);
const ready = await settled(a, "on");
assert.ok(await writes(person, a), "A did not write");
console.log("ligada pela tela: " + ready.seen.join(" → "));

// Another model takes over only after passing. The former one goes on.
await set(a.tenant, true, "segundo:1b");
assert.equal((await settled(a, "on")).answering, "segundo:1b");
await set(a.tenant, true, "reprovado:1b");
const failed = await settled(a, "error");
assert.deepEqual(
  [failed.problem, failed.answering],
  ["evaluation", "segundo:1b"],
);
assert.ok(await writes(person, a), "The former model stopped");
await set(a.tenant, true, "segundo:1b");
await settled(a, "on");

// An answer being written is not delivered after the release is withdrawn.
await ollama({ delay: 1500 });
const { id: conversation } = await person("POST", "/conversations", {
  title: "Desligar no meio",
});
await person(
  "POST",
  `/conversations/${conversation}/turns`,
  // Never asked before, so the answer is not ready in memory.
  { message: a.question + " Hoje e feriado?", scope: a.space },
  { headers: { "Idempotency-Key": randomUUID() } },
);
await pause(700);
const latest = async () =>
  (await person("GET", "/conversations/" + conversation)).turns[0];
assert.equal((await latest()).state, "running");
await set(a.tenant, false);
let turn;
do {
  await pause(200);
  turn = await latest();
} while (["queued", "running"].includes(turn.state));
assert.equal(written(turn), false);
await ollama({ delay: 0 });
assert.equal((await row(a)).state, "off");
assert.equal(written(await ask(person, a.space, a.question)), false);
assert.equal((await row(b)).state, "on");
console.log("desligada: vale na hora, inclusive para a resposta em andamento");

// Withdrawn in the middle of the preparation, it stays off.
await ollama({ delay: 400 });
await set(a.tenant, true);
await pause(3500);
await set(a.tenant, false);
await ollama({ delay: 0 });
await pause(3000);
assert.equal((await row(a)).state, "off");
assert.equal((await row(a)).answering, null);
const times = await finish();
console.log("uso da outra empresa durante tudo: " + summary(times));

// With Ollama stopped the rest goes on and the screen explains.
await ollama({ stopped: true });
status = await overview();
assert.deepEqual([status.ollama, status.models], ["stopped", []]);
const refused = await set(a.tenant, true, "primeiro:1b", { status: 409 });
assert.equal(refused.code, "local_ai_stopped");
await other("GET", "/wiki/pages");
await other("GET", "/sources");
await ollama({ stopped: false });
console.log("Ollama parado: explicado na tela, com o restante no ar");

// The emergency commands use the same state.
const make = (...parameters) =>
  execFileSync("make", parameters, { encoding: "utf8" });
make("ai-enable", "ORG=" + a.tenant, "MODEL=primeiro:1b");
assert.equal((await row(a)).state, "on");
assert.match(make("ai-status"), new RegExp(a.tenant + ": on, primeiro:1b"));
make("ai-disable", "ORG=" + a.tenant);
assert.equal((await row(a)).state, "off");
console.log("comandos make: mesmo estado da tela");

// A model the administration withdrew does not come back by itself, not even
// after an upgrade that evaluates in another way.
make("ai-enable", "ORG=" + a.tenant, "MODEL=primeiro:1b");
const active = `select id from km.knowledge_model_profiles
  where tenant_id='${a.tenant}' and state='active'`;
const profile = database(active);
await person("DELETE", "/provider-profiles/" + profile);
await set(a.tenant, true, "segundo:1b");
await settled(a, "on");
await set(a.tenant, true, "primeiro:1b");
assert.equal((await settled(a, "error")).problem, "retired");
await set(a.tenant, true, "segundo:1b");
await settled(a, "on");
await person("DELETE", "/provider-profiles/" + database(active));
database("update km.knowledge_evaluation_runs set dataset_version='anterior'");
const environment = process.env.KM_AI_DIR + "/ai.env";
writeFileSync(environment, "KM_AI_LOCAL_TENANTS=" + operator.tenant + "\n");
execFileSync("docker", [
  "restart",
  process.env.COMPOSE_PROJECT_NAME + "-api-1",
]);
make("start");
await pause(6000);
assert.equal(database(active), "");
assert.equal((await row(a)).state, "on");
assert.equal(await row(operator), undefined);
// The other organization is evaluated again and keeps its model.
assert.equal((await settled(b, "on")).answering, "primeiro:1b");
console.log("modelo retirado pela administração não volta sozinho");

// The former list enters once, with the model that already answered.
database(`delete from km.installation_imports where name='local-ai';
  delete from km.local_ai where tenant_id='${b.tenant}'`);
writeFileSync(
  environment,
  `KM_AI_LOCAL_TENANTS=${b.tenant}\nKM_AI_ANSWER_MODEL=segundo:1b\n`,
);
make("start");
const imported = await row(b);
assert.deepEqual(
  [imported.state, imported.model, imported.answering],
  ["on", "primeiro:1b", "primeiro:1b"],
);
assert.ok(await writes(other, b), "B stopped writing after the upgrade");
await set(b.tenant, false);
make("start");
assert.equal((await row(b)).state, "off");
// The screen test starts from an organization without it.
await set(a.tenant, false);
console.log("lista antiga: importada uma única vez, com o modelo em uso");
process.exit();
