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
async function authenticate(extra = {}) {
  const start = await api(sso + "/start?tenant=" + tenant);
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
const second = await authenticate({ groups: [] });
const later = await (await api("/me", { token: second.accessToken })).json();
assert.equal(later.id, me.id);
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
};
if (artifact) writeFileSync(artifact, JSON.stringify(summary, null, 2) + "\n");
console.log(JSON.stringify(summary));
