// The operator turns the local AI on and off for one organization while the
// others work. Runs inside scripts/interface-smoke.sh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { ask, client, everydayUse, summary } from "./continuity.mjs";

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
  { message: a.question, scope: a.space },
  { headers: { "Idempotency-Key": randomUUID() } },
);
await pause(700);
await set(a.tenant, false);
let turn;
do {
  await pause(200);
  [turn] = (await person("GET", "/conversations/" + conversation)).turns;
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
process.exit();
