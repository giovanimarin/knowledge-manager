// Plans, test companies, simulated invoices and payments. Runs inside
// scripts/interface-smoke.sh.
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { client, database, everydayUse, summary } from "./continuity.mjs";

const { URI } = createRequire(
  new URL("../apps/api/package.json", import.meta.url),
)("otpauth");
const fixture = JSON.parse(readFileSync(process.env.KM_FIXTURE, "utf8"));
const { base, operator, a, b } = fixture;
const platform = client(base, operator.token);
const other = client(base, a.token);
const confirmed = () =>
  database(
    "update km.session_families set step_until=now()+interval '1 hour' where step_until is not null",
  );
confirmed();
const overview = () => platform("GET", "/platform/billing");
const companyOf = async (tenant) =>
  (await overview()).companies.find(({ id }) => id === tenant);
const limits = (tenant) =>
  database(
    `select coalesce(string_agg(e::text,''),'-') from km.tenant_entitlements e where tenant_id='${tenant}'`,
  );
const today = database(
  "select (now() at time zone 'America/Sao_Paulo')::date::text",
);
const later = (days) => database(`select ('${today}'::date+${days})::text`);
const former = [a, b, operator].map(({ tenant }) => limits(tenant));

const finish = await everydayUse(base, b.token, {
  space: b.space,
  question: b.question,
  answered: ({ citations }) => citations?.length > 0,
});

// Only the operator, with a recent confirmation.
const plan = randomUUID();
const fields = {
  name: "Basico",
  memberLimit: 5,
  storageBytes: 1024 ** 3,
  cents: 9900,
  startsOn: today,
};
const planPath = "/platform/billing/plans/" + plan;
await other("GET", "/platform/billing", null, { status: 403 });
await other("PUT", planPath, fields, { status: 403 });
for (const wrong of [
  { cents: 99.5 },
  { cents: 0 },
  { memberLimit: 0 },
  { startsOn: "2027-02-31" },
  { name: "" },
])
  await platform("PUT", planPath, { ...fields, ...wrong }, { status: 400 });
await platform("PUT", planPath, fields);
await platform("PUT", planPath, fields);
await platform("PUT", "/platform/billing/plans/" + randomUUID(), fields, {
  status: 409,
});

// The mark is given at birth and never changes.
const email = "teste@example.invalid";
const draft = {
  requestId: randomUUID(),
  name: "Empresa simulada",
  email,
  owner: "Pessoa de teste",
  termsRevision: "v1",
  test: true,
  plan,
};
const made = await platform("POST", "/tenant-provisioning", draft);
const again = await platform("POST", "/tenant-provisioning", draft);
assert.deepEqual(again, made);
const tenant = made.tenant;
assert.throws(() =>
  database(
    `update km.organizations set is_test=true where tenant_id='${a.tenant}'`,
  ),
);
assert.throws(() =>
  database(
    `update km.organizations set is_test=false where tenant_id='${tenant}'`,
  ),
);
assert.equal((await companyOf(tenant)).test, true);
assert.equal((await companyOf(a.tenant)).invoices, null);

// Two requests at once, and a repeated one, make one invoice.
const invoicesPath = `/platform/tenants/${tenant}/invoices`;
const request = randomUUID();
const bill = { request, dueOn: later(7) };
const answers = await Promise.allSettled([
  platform("POST", invoicesPath, bill),
  platform("POST", invoicesPath, bill),
  platform("POST", invoicesPath, { ...bill, request: randomUUID() }),
]);
assert.ok(answers.some(({ status }) => status === "fulfilled"));
let [invoice, ...more] = (await companyOf(tenant)).invoices;
assert.equal(more.length, 0);
assert.equal(invoice.total_cents, 9900);
assert.deepEqual(
  invoice.items.map(({ cents }) => cents),
  [9900],
);
await platform(
  "POST",
  invoicesPath,
  { ...bill, request: randomUUID() },
  { status: 409 },
);
// A company that is not a test never receives one, not even by the database.
await platform(
  "PUT",
  `/platform/tenants/${a.tenant}/plan`,
  {
    plan: randomUUID(),
    confirmed: false,
  },
  { status: 404 },
);
await platform(
  "POST",
  `/platform/tenants/${a.tenant}/invoices`,
  { ...bill, request: randomUUID() },
  { status: 409 },
);
assert.throws(() =>
  database(`insert into km.billing_invoices(tenant_id,id,number,period_start,period_end,items,total_cents,due_on)
    values('${a.tenant}',gen_random_uuid(),1,'${today}','${today}','[]',1,'${today}')`),
);

// A new price does not touch what was issued.
await platform("PUT", planPath, {
  ...fields,
  cents: 19900,
  startsOn: later(1),
});
await platform(
  "PUT",
  planPath,
  { ...fields, cents: 100, startsOn: later(-1) },
  { status: 409 },
);
[invoice] = (await companyOf(tenant)).invoices;
assert.equal(invoice.total_cents, 9900);
assert.throws(() =>
  database(
    `update km.billing_invoices set total_cents=1 where id='${invoice.id}'`,
  ),
);

// Declined, waiting, approved. Paid once, whatever is repeated.
const payments = `${invoicesPath}/${invoice.id}/payments`;
const pay = (answer, key = randomUUID(), options) =>
  platform("POST", payments, { request: key, answer }, options);
await other(
  "POST",
  payments,
  { request: randomUUID(), answer: "approved" },
  { status: 403 },
);
await pay("other", undefined, { status: 400 });
assert.equal((await pay("declined")).state, "declined");
assert.equal((await pay("pending")).state, "pending");
assert.equal((await pay("pending")).state, "pending");
const key = randomUUID();
await Promise.allSettled([pay("approved", key), pay("approved", key)]);
await pay("approved", undefined, { status: 409 });
[invoice] = (await companyOf(tenant)).invoices;
assert.ok(invoice.paid_at);
assert.equal(
  database(
    `select string_agg(state,',' order by created_at) from km.billing_payments where tenant_id='${tenant}'`,
  ),
  "declined,approved",
);
console.log("uma fatura por período e um pagamento, mesmo com pedido repetido");

// What the company sees: its own bills, no cost of the operator.
const password = randomBytes(18).toString("hex");
await client(base)("POST", "/invitations/accept", {
  proof: made.proof,
  password,
  termsRevision: "v1",
});
const { accessToken } = await client(base)("POST", "/sessions", {
  orgHint: tenant,
  email,
  password,
});
const owner = client(base, accessToken);
const { uri } = await owner("POST", "/mfa/enroll", {});
await owner("POST", "/mfa/confirm", { code: URI.parse(uri).generate() });
confirmed();
assert.equal((await owner("GET", "/me")).billing, true);
const own = await owner("GET", "/organization/billing");
assert.deepEqual(Object.keys(own).sort(), [
  "cents",
  "invoices",
  "member_limit",
  "members",
  "plan",
  "questions",
  "since",
  "storage",
  "storage_limit",
  "test",
  "today",
]);
assert.equal(own.plan, "Basico");
assert.equal(own.invoices.length, 1);
assert.equal((await other("GET", "/me")).billing, false);
await other("GET", "/organization/billing", null, { status: 403 });

// Another test company sees only itself.
const second = await platform("POST", "/tenant-provisioning", {
  ...draft,
  requestId: randomUUID(),
  name: "Outra simulada",
  plan: null,
});
assert.equal(second.tenant === tenant, false);
assert.deepEqual((await companyOf(second.tenant)).invoices, []);
assert.equal(
  database(`begin; set local role km_app; select set_config('km.tenant_id','${second.tenant}',true);
    select count(*) from km.billing_invoices; rollback`)
    .split("\n")
    .at(-1),
  "0",
);
console.log("a empresa vê o próprio plano e as próprias faturas, e só");

// Smaller than the use: it warns first.
const small = randomUUID();
await platform("PUT", "/platform/billing/plans/" + small, {
  ...fields,
  name: "Minimo",
  storageBytes: 1048576,
});
database(`insert into km.memberships(tenant_id,id,email,name,password_hash)
  select '${tenant}',gen_random_uuid(),'p'||n||'@example.invalid','p','x' from generate_series(1,2) n`);
database(`update km.billing_plans set member_limit=1 where id='${small}'`);
const move = (confirmed) =>
  platform("PUT", `/platform/tenants/${tenant}/plan`, {
    plan: small,
    confirmed,
  });
const warned = await move(false);
assert.deepEqual(
  [warned.changed, warned.members, warned.member_limit],
  [false, 3, 1],
);
assert.equal((await companyOf(tenant)).plan_id, plan);
assert.equal((await move(true)).changed, true);
assert.equal((await companyOf(tenant)).plan_id, small);
assert.equal((await owner("GET", "/organization/billing")).members, 3);

assert.deepEqual(
  [a, b, operator].map(({ tenant: one }) => limits(one)),
  former,
);
assert.equal(
  database(
    `select count(*) from km.billing_invoices where tenant_id in ('${a.tenant}','${b.tenant}','${operator.tenant}')`,
  ),
  "0",
);
const actions = (await platform("GET", "/platform/audit")).map(
  ({ action }) => action,
);
for (const action of ["plan", "invoice", "payment", "subscribe"])
  assert.ok(actions.includes("platform.billing." + action), action);
console.log("as empresas que já existiam mantêm plano e limites");
console.log("uso durante tudo: " + summary(await finish()));
writeFileSync(
  process.env.KM_FIXTURE,
  JSON.stringify({ ...fixture, c: { tenant, email, password, uri } }),
  { mode: 0o600 },
);
process.exit();
