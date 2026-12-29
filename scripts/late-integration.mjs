// A test company goes from the due date to the suspension and back. Each step
// is refused by the API itself. Runs inside scripts/interface-smoke.sh.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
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

const require = createRequire(
  new URL("../apps/api/package.json", import.meta.url),
);
const { URI } = require("otpauth");
const { WebSocket } = require("ws");
const Y = require("yjs");
const fixture = JSON.parse(readFileSync(process.env.KM_FIXTURE, "utf8"));
const { base, operator, a, b } = fixture;
const platform = client(base, operator.token);
const other = client(base, a.token);
const confirmed = () =>
  database(
    "update km.session_families set step_until=now()+interval '1 hour' where step_until is not null",
  );
confirmed();
const finish = await everydayUse(base, b.token, {
  space: b.space,
  question: b.question,
  answered: ({ citations }) => citations?.length > 0,
});

const plan = randomUUID();
const today = database(
  "select (now() at time zone 'America/Sao_Paulo')::date::text",
);
await platform("PUT", "/platform/billing/plans/" + plan, {
  name: "Atraso",
  memberLimit: 5,
  storageBytes: 1024 ** 3,
  cents: 9900,
  startsOn: today,
});
const email = "atraso@example.invalid";
const password = randomBytes(18).toString("hex");
const { tenant, proof } = await platform("POST", "/tenant-provisioning", {
  requestId: randomUUID(),
  name: "Empresa em atraso",
  email,
  owner: "Pessoa de teste",
  termsRevision: "v1",
  test: true,
  plan,
});
await client(base)("POST", "/invitations/accept", {
  proof,
  password,
  termsRevision: "v1",
});
const signIn = async () =>
  (
    await client(base)("POST", "/sessions", {
      orgHint: tenant,
      email,
      password,
    })
  ).accessToken;
const token = await signIn();
const owner = client(base, token);
const { uri } = await owner("POST", "/mfa/enroll", {});
await owner("POST", "/mfa/confirm", { code: URI.parse(uri).generate() });
confirmed();
const { id: space } = await owner("POST", "/wiki/spaces", { title: "Ensaio" });
const page = await publish(
  owner,
  space,
  "Portaria",
  "O portao sul abre as 9 horas.",
);
for (let i = 0; ; i++) {
  if (
    (await ask(owner, space, "Quando abre o portao?")).answer?.citations?.length
  )
    break;
  assert.ok(i < 60, "The page was not prepared");
}
const conversation = (await owner("POST", "/conversations", { title: "Uma" }))
  .id;

const member = (await owner("GET", "/me")).id;
const service = await owner("POST", "/service-clients", {
  name: "Integração",
  expiresAt: new Date(Date.now() + 3600000).toISOString(),
});
const integration = client(base, service.key);
const group = await owner("POST", "/groups", { name: "Equipe" });

// Everything that may be lost, counted before and after.
const contents = () =>
  database(
    ["wiki_spaces", "wiki_pages", "editor_publications", "conversations"]
      .concat(["conversation_turns", "ingest_chunks", "memberships"])
      .map(
        (table) =>
          `select '${table} '||count(*) from km.${table} where tenant_id='${tenant}'`,
      )
      .join(" union all ") + " order by 1",
  );
const stage = async (expected) =>
  assert.equal((await owner("GET", "/organization/standing")).stage, expected);
const move = (path, body, options) =>
  platform("POST", `/platform/tenants/${tenant}/${path}`, body, options);
const turn = (options) =>
  owner(
    "POST",
    `/conversations/${conversation}/turns`,
    { message: "Quando abre o portao?", scope: space },
    { headers: { "Idempotency-Key": randomUUID() }, ...options },
  );

// Without an open invoice, or outside the test, nothing moves.
await move("late-payment", {}, { status: 409 });
for (const target of [a.tenant, b.tenant, operator.tenant])
  for (const [path, body] of [
    ["late-payment", {}],
    ["simulated-days", { days: 40 }],
  ])
    await platform("POST", `/platform/tenants/${target}/${path}`, body, {
      status: 409,
    });
await other(
  "POST",
  `/platform/tenants/${tenant}/simulated-days`,
  { days: 1 },
  { status: 403 },
);
await owner(
  "PUT",
  "/platform/billing/rules",
  { notice: 1, secondNotice: 2, aiPaused: 3, readOnly: 4, suspended: 5 },
  { status: 403 },
);
for (const target of [a.tenant, operator.tenant])
  assert.throws(() =>
    database(
      `update km.organizations set billing_stage='read_only' where tenant_id='${target}'`,
    ),
  );
await platform(
  "PUT",
  "/platform/billing/rules",
  { notice: 5, secondNotice: 5, aiPaused: 10, readOnly: 15, suspended: 30 },
  { status: 400 },
);

const bill = async () => {
  const request = randomUUID();
  const now = (await platform("GET", "/platform/billing")).companies.find(
    ({ id }) => id === tenant,
  ).today;
  await platform("POST", `/platform/tenants/${tenant}/invoices`, {
    request,
    dueOn: database(`select ('${now}'::date+7)::text`),
  });
  const { companies } = await platform("GET", "/platform/billing");
  return companies
    .find(({ id }) => id === tenant)
    .invoices.find(({ paid_at }) => !paid_at).id;
};
const pay = (invoice) =>
  move(`invoices/${invoice}/payments`, {
    request: randomUUID(),
    answer: "approved",
  });
const whole = contents();
const kept = (text) =>
  text.split("\n").filter((line) => !line.startsWith("wiki_spaces"));
const untouched = () => assert.deepEqual(kept(contents()), kept(whole));
let invoice = await bill();
await stage("none");
await move("late-payment", {});
await stage("notice");
await move("simulated-days", { days: 4 });
await stage("second_notice");

// New questions are refused. The rest goes on.
await move("simulated-days", { days: 5 });
await stage("ai_paused");
assert.match(
  JSON.stringify(await turn({ status: 403 })),
  /respostas com IA estão pausadas|ai_paused/,
);
await owner(
  "POST",
  "/knowledge/answers",
  { question: "Quando abre o portao?", scope: space },
  { status: 403 },
);
assert.ok((await owner("GET", "/search?q=portao&mode=lexical")).results.length);
const { id: written } = await owner("POST", "/wiki/spaces", {
  title: "Durante a pausa",
});
assert.ok(written);

// Someone has the editor open when the company starts to only read.
const editor = new WebSocket(
  base.replace(/^http/, "ws") + "/v1/collaboration/" + page,
);
const frames = [];
let closed;
editor.on("message", (bytes) => frames.push(JSON.parse(bytes.toString())));
editor.on("close", (code) => (closed = code));
await new Promise((resolve, reject) => {
  editor.once("open", resolve);
  editor.once("error", reject);
});
editor.send(JSON.stringify({ type: "auth", token }));
const until = async (condition, what) => {
  for (let i = 0; i < 100; i++) {
    const found = await condition();
    if (found) return found;
    await pause(100);
  }
  assert.fail(what);
};
const synced = (write) => () =>
  frames.findLast((frame) => frame.type === "sync" && frame.write === write);
const open = await until(synced(true), "The editor did not open");

await move("simulated-days", { days: 5 });
await stage("read_only");
await until(synced(false), "The open editor still writes");
const doc = new Y.Doc();
Y.applyUpdate(doc, Buffer.from(open.snapshot, "base64"));
const vector = Y.encodeStateVector(doc);
doc.getArray("blocks").get(0).get("text").insert(0, "Fora. ");
const revision = () =>
  database(
    `select revision from km.wiki_pages where tenant_id='${tenant}' and id='${page}'`,
  );
const saved = revision();
editor.send(
  JSON.stringify({
    type: "update",
    operationId: randomUUID(),
    generation: open.generation,
    update: Buffer.from(Y.encodeStateAsUpdate(doc, vector)).toString("base64"),
  }),
);
await until(() => closed, "The open editor was not refused");
assert.equal(closed, 4403);
assert.equal(revision(), saved);
const refused = { status: 403 };
untouched();
await owner("POST", "/wiki/spaces", { title: "Não" }, refused);
await owner("POST", "/conversations", { title: "Não" }, refused);
await owner(
  "POST",
  "/wiki/import-jobs",
  { format: "markdown", spaceId: space, items: [{ title: "x", content: "x" }] },
  refused,
);
await owner(
  "POST",
  "/sources/uploads",
  { space, name: "x.txt", size: 10, modified: 1 },
  refused,
);
await owner(
  "POST",
  "/members/invitations",
  { email: "x@example.invalid", name: "x" },
  refused,
);
await turn(refused);
await integration("POST", "/wiki/spaces", { title: "Não" }, refused);
// Taking an access away goes on. Giving one does not.
const membership = `/groups/${group.id}/members`;
await owner("PATCH", membership, { members: [member] }, refused);
await owner("PATCH", membership, { members: [] });
await integration("GET", "/me");
await owner("DELETE", "/service-clients/" + service.id);
await integration("GET", "/me", null, { status: 401 });
// Reading, taking data out and the bill go on.
assert.ok((await owner("GET", "/search?q=portao&mode=lexical")).results.length);
assert.equal((await owner("GET", "/wiki/pages/" + page)).id, page);
await owner("POST", "/wiki/export-jobs", {
  format: "markdown",
  pageIds: [page],
});
assert.equal(
  (await owner("GET", "/organization/billing")).invoices[0].paid_at,
  null,
);
// Background work of the company waits, and goes on after the payment.
const waiting = randomUUID();
const job = () =>
  database(
    `select status from km.ingest_jobs where tenant_id='${tenant}' and id='${waiting}'`,
  );
database(`insert into km.ingest_jobs(tenant_id,id,page_id,publication_id,kind)
  select tenant_id,'${waiting}',page_id,id,'published' from km.editor_publications
  where tenant_id='${tenant}' and page_id='${page}'`);
await pause(5000);
assert.equal(job(), "queued");

await move("simulated-days", { days: 15 });
await owner("GET", "/me", null, { status: 401 });
await client(base)(
  "POST",
  "/sessions",
  { orgHint: tenant, email, password },
  { status: 401 },
);
const situation = async () =>
  (await platform("GET", "/platform/billing")).stages[tenant];
assert.deepEqual(await situation(), {
  stage: "suspended",
  suspended: true,
  manual: false,
});
untouched();
// The reason of each step is the invoice that was not paid.
assert.equal(
  database(`select count(distinct action)||' '||count(distinct resource_id)||' '||min(resource_id::text)
    from km.identity_audit where tenant_id='${tenant}' and action like 'billing.late-%'`),
  "5 1 " + invoice,
);
console.log("cada etapa recusada direto na API, da pausa à suspensão");

// The operator cannot lift it, and a payment does not lift what the operator did.
const lifecycle = (state, options) =>
  platform(
    "PATCH",
    `/platform/tenants/${tenant}/lifecycle`,
    { state },
    options,
  );
await lifecycle("active", { status: 409 });
await lifecycle("suspended");
await pay(invoice);
assert.deepEqual(await situation(), {
  stage: "none",
  suspended: true,
  manual: true,
});
await owner("GET", "/me", null, { status: 401 });
assert.equal(job(), "queued");
await lifecycle("active");
await until(() => job() === "done", "The waiting work did not go on");

// Without a manual suspension, the payment is enough.
invoice = await bill();
await move("late-payment", {});
await move("simulated-days", { days: 29 });
assert.equal((await situation()).stage, "suspended");
await pay(invoice);
assert.deepEqual(await situation(), {
  stage: "none",
  suspended: false,
  manual: false,
});
await owner("GET", "/me", null, { status: 401 });
// Back in with the same password. The authenticator is asked as always.
const back = await client(base)("POST", "/sessions", {
  orgHint: tenant,
  email,
  password,
});
assert.ok(
  back.challenge ?? back.accessToken,
  JSON.stringify(Object.keys(back)),
);
untouched();
assert.equal(
  database(`select count(*) from km.wiki_spaces where tenant_id='${tenant}'`),
  "2",
);
console.log("pago, a empresa volta e nada foi apagado");

const history = database(
  `select string_agg(distinct action,',' order by action) from km.identity_audit where tenant_id='${tenant}' and occurred_at is not null and action like 'billing.%'`,
);
for (const action of [
  "clock-advanced",
  "late-notice",
  "late-second_notice",
  "late-ai_paused",
  "late-read_only",
  "late-suspended",
  "restriction-none",
])
  assert.ok(history.includes("billing." + action), action);
assert.equal(
  database(
    `select count(*) from km.organizations where billing_stage<>'none' or state<>'active'`,
  ),
  "0",
);
console.log("uso da outra empresa durante tudo: " + summary(await finish()));
writeFileSync(
  process.env.KM_FIXTURE,
  JSON.stringify({ ...fixture, c: { tenant, email, password, uri } }),
  { mode: 0o600 },
);
process.exit();
