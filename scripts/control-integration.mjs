import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  Dependencies,
  sql,
} from "./api/node_modules/@km/foundation/dist/index.js";
import { control } from "./api/dist/control/control.js";
import {
  confirmPublicTrial,
  requestPublicTrial,
} from "./api/dist/control/public-trial.js";
import { modelBudget } from "./api/dist/knowledge/admission.js";
import { Management } from "./api/dist/identity/management.js";
import { digest, token } from "./api/dist/identity/security.js";
import { Sessions } from "./api/dist/identity/sessions.js";

assert.equal(process.env.KM_EXECUTION_CLASS, "disposable-smoke");
const [, , organization, operator, foreign] = process.argv;
const db = new Dependencies();
const sessions = new Sessions(db);
const endpoint = (auth, method, path, body = {}) =>
  control(sessions, auth, method, path, body, new URLSearchParams());

async function session(tenant, member, step = true) {
  const access = token(tenant, "a");
  await db.inTenant(tenant, (tx) =>
    sql`insert into km.session_families
      (tenant_id,id,member_id,access_digest,refresh_digest,access_until,expires_at,step_until)
      values(${tenant},${randomUUID()},${member},${digest(access)},${randomUUID()},
        now()+interval '5 minutes',now()+interval '1 hour',
        case when ${step} then now()+interval '5 minutes' end)`.execute(tx),
  );
  return "Bearer " + access;
}

try {
  process.env.KM_PLATFORM_OPERATORS = organization + "/" + operator;
  await db.inTenant(organization, (tx) =>
    sql`update km.memberships set totp_secret='disposable-fixture'
      where tenant_id=${organization} and id=${operator} and totp_secret is null`.execute(
      tx,
    ),
  );
  await db.inTenant(organization, async (tx) => {
    const role = randomUUID();
    await sql`insert into km.identity_roles(tenant_id,id,name,actions)
      values(${organization},${role},'C7 onboarding smoke',
        ARRAY['content.read','content.edit','content.acl.manage','knowledge.govern'])`.execute(
      tx,
    );
    await sql`insert into km.identity_grants(tenant_id,id,role_id,member_id,effect)
      values(${organization},${randomUUID()},${role},${operator},'allow')`.execute(
      tx,
    );
  });
  const auth = await session(organization, operator);
  const weak = await session(organization, operator, false);
  const foreignId = await db.inTenant(foreign, async (tx) => {
    const { rows } =
      await sql`select id from km.memberships where admin limit 1`.execute(tx);
    return rows[0].id;
  });
  await db.inTenant(foreign, (tx) =>
    sql`update km.memberships set totp_secret='disposable-fixture'
      where tenant_id=${foreign} and id=${foreignId} and totp_secret is null`.execute(
      tx,
    ),
  );
  const foreignAuth = await session(foreign, foreignId);
  await assert.rejects(endpoint(foreignAuth, "GET", "/v1/platform/tenants"), {
    status: 403,
  });
  await assert.rejects(endpoint(weak, "GET", "/v1/platform/tenants"), {
    status: 403,
  });
  const localAi = "/v1/platform/tenants/" + foreign + "/local-ai";
  for (const refused of [foreignAuth, weak]) {
    await assert.rejects(endpoint(refused, "GET", "/v1/platform/local-ai"), {
      status: 403,
    });
    await assert.rejects(
      endpoint(refused, "PUT", localAi, { enabled: false }),
      {
        status: 403,
      },
    );
  }
  await db.inTenant(organization, async (tx) => {
    const foreignRows =
      await sql`select tenant_id from km.organizations where tenant_id=${foreign}`.execute(
        tx,
      );
    assert.equal(foreignRows.rows.length, 0);
  });
  const deployment = randomUUID();
  const migration = "/v1/deployments/" + deployment + "/migrations";
  const operation = { requestId: randomUUID(), tenantId: foreign };
  await assert.rejects(endpoint(foreignAuth, "POST", migration, operation), {
    status: 403,
  });
  const requested = await endpoint(auth, "POST", migration, operation);
  assert.equal(requested.state, "requested");
  assert.deepEqual(
    await endpoint(auth, "POST", migration, operation),
    requested,
  );
  const restore = await endpoint(auth, "POST", "/v1/restore-runs", {
    ...operation,
    requestId: randomUUID(),
    deploymentId: deployment,
    artifactId: randomUUID(),
  });
  assert.equal(restore.state, "requested");
  const cancel = "/v1/platform/deployment-requests/" + requested.id;
  assert.equal((await endpoint(auth, "DELETE", cancel)).state, "cancelled");
  await assert.rejects(endpoint(auth, "DELETE", cancel), { status: 409 });
  const directory = await endpoint(auth, "GET", "/v1/platform/tenants");
  assert.ok(directory.tenants.some((company) => company.tenant_id === foreign));
  const draft = {
    requestId: randomUUID(),
    name: "Control trial fixture",
    owner: "Trial owner",
    email: "owner@example.invalid",
    termsRevision: "v1",
  };
  const standard = await endpoint(auth, "POST", "/v1/tenant-provisioning", {
    ...draft,
    requestId: randomUUID(),
    name: "Standard fixture",
  });
  const quota = { memberLimit: 12, storageBytes: 52428800 };
  const quotaPath = "/v1/platform/tenants/" + standard.tenant + "/quotas";
  await assert.rejects(endpoint(foreignAuth, "PATCH", quotaPath, quota), {
    status: 403,
  });
  assert.deepEqual(await endpoint(auth, "PATCH", quotaPath, quota), quota);
  const provisioned = await endpoint(auth, "POST", "/v1/trials", draft);
  assert.deepEqual(
    await endpoint(auth, "POST", "/v1/trials", draft),
    provisioned,
  );
  await assert.rejects(
    endpoint(auth, "POST", "/v1/trials", { ...draft, name: "changed" }),
    { status: 409 },
  );
  const manager = new Management(sessions);
  const invitation = {
    proof: provisioned.proof,
    password: "disposable-password-" + randomUUID(),
  };
  await assert.rejects(manager.accept(invitation));
  const accepted = await manager.accept({ termsRevision: "v1", ...invitation });
  const tenant = provisioned.tenant;
  await assert.rejects(
    endpoint(auth, "PATCH", "/v1/platform/tenants/" + tenant + "/quotas", {
      memberLimit: 11,
      storageBytes: 1000000000,
    }),
    { status: 409 },
  );
  await db.inTenant(tenant, async (tx) => {
    const { rows } = await sql`select member_limit,storage_bytes,credit_cents,
      expires_at>now()+interval '13 days' valid from km.tenant_entitlements`.execute(
      tx,
    );
    assert.deepEqual(rows, [
      {
        member_limit: 10,
        storage_bytes: "1000000000",
        credit_cents: 2000,
        valid: true,
      },
    ]);
    const owner =
      await sql`select admin from km.memberships where id=${accepted.id}`.execute(
        tx,
      );
    assert.deepEqual(owner.rows, [{ admin: true }]);
    const permissions = await sql`select distinct unnest(r.actions) action
      from km.identity_grants g join km.identity_roles r
      on (r.tenant_id,r.id)=(g.tenant_id,g.role_id) where g.member_id=${accepted.id}`.execute(
      tx,
    );
    assert.ok(
      permissions.rows.some(({ action }) => action === "knowledge.govern"),
    );
    assert.ok(permissions.rows.some(({ action }) => action === "content.edit"));
    await sql`insert into km.memberships(tenant_id,id,name,email,password_hash)
      select ${tenant},gen_random_uuid(),'Fixture',n||'@example.invalid','fixture'
      from generate_series(1,9) n`.execute(tx);
  });
  await assert.rejects(
    db.inTenant(tenant, (tx) =>
      sql`insert into km.memberships(tenant_id,id,name,email,password_hash)
      values(${tenant},${randomUUID()},'Excess','x@example.invalid','fixture')`.execute(
        tx,
      ),
    ),
    { constraint: "control_member_limit" },
  );
  const branded = await endpoint(auth, "PATCH", "/v1/organization/branding", {
    label: "Fixture branding",
    accent: "#123456",
  });
  assert.equal(branded.label, "Fixture branding");
  const anotherBrand = await endpoint(
    foreignAuth,
    "GET",
    "/v1/organization/branding",
  );
  assert.notEqual(anotherBrand.label, branded.label);
  await endpoint(
    auth,
    "PATCH",
    "/v1/platform/tenants/" + tenant + "/lifecycle",
    {
      state: "suspended",
    },
  );
  const check = await endpoint(auth, "GET", "/v1/platform/tenants");
  assert.equal(
    check.tenants.find((row) => row.tenant_id === tenant)?.state,
    "suspended",
  );
  const conversion = "/v1/platform/tenants/" + tenant + "/trial-conversion";
  assert.deepEqual(await endpoint(auth, "POST", conversion), {
    plan: "standard",
  });
  await db.inTenant(tenant, async (tx) => {
    const { rows } =
      await sql`select plan,expires_at from km.tenant_entitlements`.execute(tx);
    assert.deepEqual(rows, [{ plan: "standard", expires_at: null }]);
    const owners = await sql`select id from km.memberships where admin`.execute(
      tx,
    );
    assert.ok(owners.rows.some(({ id }) => id === accepted.id));
  });
  assert.deepEqual(
    await endpoint(
      auth,
      "PATCH",
      "/v1/platform/tenants/" + foreign + "/flags",
      {
        onboardingGuide: false,
      },
    ),
    { onboardingGuide: false },
  );
  assert.deepEqual(
    await endpoint(foreignAuth, "GET", "/v1/organization/features"),
    { onboardingGuide: false },
  );
  assert.deepEqual(await endpoint(auth, "GET", "/v1/organization/features"), {
    onboardingGuide: true,
  });
  const post = (path, authorization, body) =>
    fetch("http://127.0.0.1:3000/v1" + path, {
      method: "POST",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const actionCatalog = await fetch("http://127.0.0.1:3000/v1/role-actions", {
    headers: { authorization: auth },
  });
  assert.ok(actionCatalog.ok);
  assert.ok((await actionCatalog.json()).includes("content.read"));
  const roleBody = { name: "Onboarding role", actions: ["content.read"] };
  assert.equal((await post("/roles", weak, roleBody)).status, 403);
  assert.ok((await post("/roles", auth, roleBody)).ok);
  const client = await post("/service-clients", auth, {
    name: "Onboarding service",
    expiresAt: new Date(Date.now() + 86400000).toISOString(),
  });
  assert.ok(client.ok);
  const issuedClient = await client.json();
  const servicePath = "/service-clients/" + issuedClient.id;
  assert.equal((await post(servicePath + "/rotate", weak, {})).status, 403);
  const rotated = await post(servicePath + "/rotate", auth, {});
  assert.ok(rotated.ok);
  assert.notEqual((await rotated.json()).key, issuedClient.key);
  const ended = await fetch("http://127.0.0.1:3000/v1" + servicePath, {
    method: "DELETE",
    headers: { authorization: auth },
  });
  assert.ok(ended.ok);
  assert.equal((await post(servicePath + "/rotate", auth, {})).status, 404);
  const team = await post("/groups", auth, { name: "Onboarding group" });
  assert.ok(team.ok);
  const { id: teamId } = await team.json();
  const membersUrl = "http://127.0.0.1:3000/v1/groups/" + teamId + "/members";
  const patchMembers = (authorization) =>
    fetch(membersUrl, {
      method: "PATCH",
      headers: { authorization, "content-type": "application/json" },
      body: JSON.stringify({ members: [operator] }),
    });
  assert.equal((await patchMembers(weak)).status, 403);
  assert.ok((await patchMembers(auth)).ok);
  const groupMembers = await fetch(membersUrl, {
    headers: { authorization: auth },
  });
  assert.deepEqual(await groupMembers.json(), { members: [operator] });
  assert.equal(
    (await fetch(membersUrl, { headers: { authorization: foreignAuth } }))
      .status,
    404,
  );
  const space = await post("/wiki/spaces", auth, { title: "Onboarding C7" });
  assert.ok(space.ok, "create onboarding space: " + space.status);
  const { id: spaceId } = await space.json();
  const page = await post("/wiki/pages", auth, {
    spaceId,
    title: "Onboarding export",
    content: "Disposable document",
  });
  assert.ok(page.ok, "create export document: " + page.status);
  const archive = await post("/wiki/export-jobs", auth, {
    spaceId,
    format: "zip",
  });
  assert.ok(archive.ok, "create ZIP job: " + archive.status);
  const { id: archiveId } = await archive.json();
  const archiveUrl = "http://127.0.0.1:3000/v1/wiki/export-jobs/" + archiveId;
  const download = (authorization) =>
    fetch(archiveUrl, { headers: { authorization } });
  assert.equal((await download(foreignAuth)).status, 404);
  const authorizedExport = await download(auth);
  assert.ok(authorizedExport.ok);
  const exported = await authorizedExport.json();
  assert.ok(exported.files.some((file) => file.filename.endsWith(".zip")));
  const source = { spaceId, title: "Onboarding source" };
  assert.ok(!(await post("/ingestion/sources", foreignAuth, source)).ok);
  const created = await post("/ingestion/sources", auth, source);
  assert.ok(created.ok);
  const createdSource = await created.json();
  const listSources = (authorization) =>
    fetch("http://127.0.0.1:3000/v1/ingestion/sources", {
      headers: { authorization },
    });
  const visibleSources = await (await listSources(auth)).json();
  assert.ok(visibleSources.some(({ id }) => id === createdSource.id));
  const foreignSources = await (await listSources(foreignAuth)).json();
  assert.ok(!foreignSources.some(({ id }) => id === createdSource.id));
  const profile = await post("/provider-profiles", auth, {
    provider: "ollama",
    scope: "tenant",
    model: "onboarding-fixture",
  });
  assert.ok(profile.ok, "create local profile: " + profile.status);
  const channel = {
    provider: "whatsapp",
    name: "Onboarding channel",
    credential: JSON.stringify({
      apiVersion: "v23.0",
      accountId: "123456789",
      phoneId: "987654321",
      accessToken: "fixture-access",
      appSecret: "fixture-app",
      verifyToken: "disposable-fixture-verify-token",
    }),
  };
  assert.equal((await post("/installations", weak, channel)).status, 403);
  const installed = await post("/installations", auth, channel);
  assert.ok(installed.ok, "create disabled installation: " + installed.status);
  const installation = await installed.json();
  assert.equal(installation.active, false);
  const activation = await fetch(
    "http://127.0.0.1:3000/v1/installations/" + installation.id,
    {
      method: "PATCH",
      headers: { authorization: auth, "content-type": "application/json" },
      body: JSON.stringify({ active: true }),
    },
  );
  assert.equal(activation.status, 409);
  process.env.KM_PUBLIC_TRIAL_EMAIL_URL = "https://mail.example.invalid/trials";
  process.env.KM_PUBLIC_TRIAL_ORIGIN = "https://km.example.invalid";
  process.env.KM_PUBLIC_TRIAL_EMAIL_KEY = "disposable-relay-key";
  let mailed = 0;
  let confirmation;
  const relay = async (_url, options) => {
    mailed++;
    const message = JSON.parse(options.body);
    assert.equal(message.to, "public@example.invalid");
    confirmation = new URLSearchParams(
      new URL(message.text.split(" ").at(-1)).hash.slice(1),
    ).get("confirmarTrial");
    return new Response(null, { status: 202 });
  };
  const applicant = {
    company: "Public trial fixture",
    owner: "Public owner",
    email: "public@example.invalid",
  };
  assert.deepEqual(
    await requestPublicTrial(sessions, applicant, "fixture", relay),
    {
      accepted: true,
    },
  );
  await requestPublicTrial(sessions, applicant, "fixture", relay);
  assert.equal(mailed, 1);
  const publicPassword = "disposable-public-password";
  const publicInput = {
    proof: confirmation,
    password: publicPassword,
    termsRevision: "v1",
  };
  await assert.rejects(
    confirmPublicTrial(sessions, manager, {
      ...publicInput,
      termsRevision: "",
    }),
    { status: 400 },
  );
  const activated = await confirmPublicTrial(sessions, manager, publicInput);
  await assert.rejects(confirmPublicTrial(sessions, manager, publicInput), {
    status: 401,
  });
  await db.inTenant(activated.tenant, async (tx) => {
    const { rows } = await sql`select m.admin,e.credit_cents
      from km.memberships m join km.tenant_entitlements e using(tenant_id)
      where m.id=${activated.member}`.execute(tx);
    assert.deepEqual(rows, [{ admin: true, credit_cents: 2000 }]);
  });
  const budget = modelBudget(db, activated.tenant);
  delete process.env.KM_TRIAL_MODEL_MICROCENTS_PER_UNIT;
  await assert.rejects(budget(1, 1000), { status: 503 });
  process.env.KM_TRIAL_MODEL_MICROCENTS_PER_UNIT = "100000000";
  const attempts = await Promise.allSettled([
    budget(15, 1000),
    budget(15, 1000),
  ]);
  const spent = attempts.find((item) => item.status === "fulfilled");
  assert.ok(spent?.value);
  assert.equal(
    attempts.filter(({ status }) => status === "fulfilled").length,
    1,
  );
  await spent.value(5);
  assert.ok(await budget(15, 1000));
  await assert.rejects(budget(1, 1000), { status: 429 });
  await modelBudget(db, foreign)(25, 1000);
  const example = await fetch("http://127.0.0.1:3000/v1/demo?q=convite");
  assert.equal(example.status, 200);
  const data = await example.json();
  assert.equal(data.uploadAllowed, false);
  assert.deepEqual(
    data.entries.map(({ id }) => id),
    ["access"],
  );
  console.log(
    "PKG-12: C7, step-up, provisionamento, trial, quota, branding e demo aprovados",
  );
} finally {
  await db.close();
}
