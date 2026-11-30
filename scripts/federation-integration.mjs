import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { inflateRawSync } from "node:zlib";
import {
  certificate,
  signedResponse,
  signedLogout,
} from "./federation/saml-fixture.mjs";

const [input, artifact] = process.argv.slice(2);
const { tenant, adminA, adminB, workerTenantB } = JSON.parse(
  readFileSync(input, "utf8"),
);
const origin = process.env.KM_SSO_PUBLIC_ORIGIN;
const base = process.env.KM_BASE_URL;
const api = async (
  path,
  { method = "GET", token, body, cookie, form, status = 200 } = {},
) => {
  const response = await fetch(base + "/v1" + path, {
    method,
    redirect: "manual",
    signal: AbortSignal.timeout(10000),
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(cookie ? { Cookie: cookie } : {}),
      ...(body ? { "Content-Type": "application/json", Origin: origin } : {}),
      ...(form ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
    },
    ...(body
      ? { body: JSON.stringify(body) }
      : form
        ? { body: new URLSearchParams(form) }
        : {}),
  });
  assert.equal(response.status, status, method + " " + path.split("?")[0]);
  return response;
};
const keys = certificate();
const issuer = "urn:km:fixture:idp";
const audience = "urn:km:fixture:sp";
const group = await (
  await api("/groups", {
    method: "POST",
    token: adminA,
    body: { name: "Federation fixture readers" },
  })
).json();
const resource = randomUUID(),
  role = randomUUID();
execFileSync(
  "docker",
  [
    "compose",
    "--env-file",
    process.env.KM_ENV_FILE,
    "exec",
    "-T",
    "db",
    "psql",
    "-Xq",
    "-v",
    "ON_ERROR_STOP=1",
    "-U",
    "km_bootstrap",
    "-d",
    "km",
    "-c",
    `insert into km.identity_resources(tenant_id,id,classification) values('${tenant}','${resource}','internal');
 insert into km.identity_roles(tenant_id,id,name,actions) values('${tenant}','${role}','Federated reader fixture',array['content.read']);
 insert into km.identity_grants(tenant_id,id,role_id,group_id,resource_id,effect)
 values('${tenant}',gen_random_uuid(),'${role}','${group.id}','${resource}','allow');`,
  ],
  { stdio: "ignore" },
);
const mayRead = async (token) =>
  (
    await (
      await api("/access/check", {
        method: "POST",
        token,
        body: { action: "content.read", resourceId: resource },
      })
    ).json()
  ).allowed;
const identity = await (
  await api("/idp-connections", {
    method: "POST",
    token: adminA,
    body: {
      name: "Disposable SAML",
      protocol: "saml",
      config: {
        issuer,
        entry: "https://idp.example.test/saml",
        clientId: audience,
        certificates: [keys.cert],
        responseSigned: false,
        jit: true,
        groups: { readers: group.id },
      },
    },
  })
).json();
const connection = "/idp-connections/" + identity.id;
await api(connection, { token: adminB, status: 404 });
await api(connection + "/activate", {
  method: "POST",
  token: adminA,
  body: {},
  status: 409,
});
await api(connection + "/tests", { method: "POST", token: adminA, body: {} });
await api(connection + "/activate", {
  method: "POST",
  token: adminA,
  body: {},
});
const providers = await (await api("/sso/providers?tenant=" + tenant)).json();
assert.equal(providers[0].id, identity.id);
assert.deepEqual(
  await (await api("/sso/providers?tenant=" + workerTenantB)).json(),
  [],
);
const metadata = await (
  await api("/sso/" + identity.id + "/metadata?tenant=" + tenant)
).text();
assert.match(metadata, /EntityDescriptor/);
const sso = "/sso/" + identity.id;
const acs = origin + "/v1" + sso + "/acs";
async function authenticate(
  extra = {},
  { expected = true, invitation, handoffOnly = false } = {},
) {
  const start = await api(
    sso + "/start?tenant=" + tenant,
    invitation ? { method: "POST", body: { invitation } } : {},
  );

  assert.match(
    start.headers.get("set-cookie"),
    /HttpOnly; Secure; SameSite=None/,
  );
  const cookie = start.headers.get("set-cookie").split(";")[0];
  const { url } = await start.json();
  const params = new URL(url).searchParams;
  const request = inflateRawSync(
    Buffer.from(params.get("SAMLRequest"), "base64"),
  ).toString();
  const requestId = /\bID="([^"]+)"/.exec(request)?.[1];
  assert.ok(requestId);
  const form = {
    RelayState: params.get("RelayState"),
    SAMLResponse: signedResponse({
      ...keys,
      issuer,
      audience,
      acs,
      request: requestId,
      ...extra,
    }),
  };
  const invalid = await api(sso + "/acs", {
    method: "POST",
    form,
    cookie: "__Host-km-sso=" + "a".repeat(43),
    status: 303,
  });
  assert.equal(invalid.headers.get("location"), "/#ssoError=1");
  const complete = await api(sso + "/acs", {
    method: "POST",
    form,
    cookie,
    status: 303,
  });
  if (!expected) {
    assert.equal(complete.headers.get("location"), "/#ssoError=1");
    return;
  }
  const proof = new URL(complete.headers.get("location"), origin).hash.replace(
    "#sso=",
    "",
  );
  assert.match(proof, /\.y\./);
  const again = await api(sso + "/acs", {
    method: "POST",
    form,
    cookie,
    status: 303,
  });
  assert.equal(again.headers.get("location"), "/#ssoError=1");
  if (handoffOnly) return { proof, cookie };
  const session = await (
    await api("/sso/redeem", { method: "POST", body: { proof }, cookie })
  ).json();
  await api("/sso/redeem", {
    method: "POST",
    body: { proof },
    cookie,
    status: 401,
  });
  return session;
}
const first = await authenticate();
const me = await (await api("/me", { token: first.accessToken })).json();
assert.equal(me.tenant, tenant);
assert.equal(me.email, "federated@example.test");
assert.equal(await mayRead(first.accessToken), true);
await authenticate({ subject: "other-subject" }, { expected: false });
const assisted = await (
  await api("/external-identities/invitations", {
    method: "POST",
    token: adminA,
    body: { connectionId: identity.id, memberId: me.id },
  })
).json();
const linked = await authenticate(
  { subject: "assisted-subject", groups: [] },
  { invitation: assisted.ticket },
);
assert.equal(
  (await (await api("/me", { token: linked.accessToken })).json()).id,
  me.id,
);
await api(sso + "/start?tenant=" + tenant, {
  method: "POST",
  body: { invitation: assisted.ticket },
  status: 401,
});
const second = await authenticate({ groups: [] });
const later = await (await api("/me", { token: second.accessToken })).json();
assert.equal(later.id, me.id);
assert.equal(await mayRead(second.accessToken), false);
const predecessor = await authenticate({
  subject: "predecessor",
  address: "predecessor@example.test",
  groups: [],
  session: "predecessor-session",
});
const old = await (await api("/me", { token: predecessor.accessToken })).json();
const stale = await authenticate(
  { subject: "predecessor", address: "predecessor@example.test", groups: [] },
  { handoffOnly: true },
);
const [predecessorLink] = await (
  await api("/external-identities?member=" + old.id, { token: adminA })
).json();
const consolidation = {
  connectionId: identity.id,
  memberId: me.id,
  supersedeIdentityId: predecessorLink.id,
};
await api("/external-identities/invitations", {
  method: "POST",
  token: adminA,
  body: consolidation,
  status: 409,
});
await api("/members/" + old.id, {
  method: "PATCH",
  token: adminA,
  body: { state: "suspended" },
});
await api("/external-identities/" + predecessorLink.id, {
  method: "DELETE",
  token: adminA,
});
const transfer = await (
  await api("/external-identities/invitations", {
    method: "POST",
    token: adminA,
    body: consolidation,
  })
).json();
const consolidated = await authenticate(
  {
    subject: "predecessor",
    address: "predecessor@example.test",
    groups: [],
    session: "consolidated-session",
  },
  { invitation: transfer.ticket },
);
assert.equal(
  (await (await api("/me", { token: consolidated.accessToken })).json()).id,
  me.id,
);
await api("/me", { token: predecessor.accessToken, status: 401 });
await api("/members/" + old.id, {
  method: "PATCH",
  token: adminA,
  body: { state: "active" },
});
await api("/sso/redeem", {
  method: "POST",
  body: { proof: stale.proof },
  cookie: stale.cookie,
  status: 401,
});

const slo = origin + "/v1" + sso + "/slo?tenant=" + tenant;
await api(sso + "/slo?tenant=" + tenant, {
  method: "POST",
  form: { SAMLRequest: signedLogout({ ...keys, issuer, url: slo }) },
});
await api("/me", { token: second.accessToken, status: 401 });
await api("/me", { token: adminB });
await api(connection, { method: "DELETE", token: adminA });
const summary = {
  protocol: "saml",
  signedAssertion: true,
  replayDenied: true,
  cookieBinding: true,
  stableJit: true,
  tenantIsolation: true,
  signedLogout: true,
  groupGrantDriftReconciled: true,
  emailCollisionDenied: true,
  assistedInvitationConsumed: true,
  supervisedConsolidation: true,
  oldHandoffRevoked: true,
};
if (artifact) writeFileSync(artifact, JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify(summary));
