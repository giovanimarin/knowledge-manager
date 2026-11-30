import assert from "node:assert/strict";
import { test } from "node:test";
import {
  generateKeyPair,
  SignJWT,
  exportJWK,
} from "../apps/api/node_modules/jose/dist/webapi/index.js";
import {
  configFrom,
  oidcStart,
  validateSamlEnvelope,
  validateSignedRecipient,
  verifyOidcToken,
} from "../apps/api/dist/federation/protocol.js";

process.env.KM_SSO_PROVIDER_ORIGINS =
  "https://idp.example.test,https://keys.example.test";
const issuer = "https://idp.example.test/tenant";
const config = configFrom("oidc", {
  issuer,
  entry: issuer + "/authorize",
  tokenUrl: issuer + "/token",
  jwksUrl: "https://keys.example.test/jwks",
  clientId: "km-test",
  domain: "company.example",
  tenantClaim: "organization",
});
const acs = "https://km.example.test/v1/sso/example/acs";

test("OIDC pins endpoints and starts Code with nonce and S256", () => {
  assert.throws(
    () =>
      configFrom("oidc", {
        ...config,
        jwksUrl: "https://other.example.test/keys",
      }),
    { status: 400 },
  );
  assert.throws(
    () =>
      configFrom("oidc", {
        ...config,
        jwksUrl: "https://user@keys.example.test/keys",
      }),
    { status: 400 },
  );
  const url = new URL(
    oidcStart(
      config,
      "https://km.example.test/cb",
      "state",
      "nonce",
      "verifier",
    ),
  );
  assert.equal(url.searchParams.get("state"), "state");
  assert.equal(url.searchParams.get("nonce"), "nonce");
  assert.equal(url.searchParams.get("response_type"), "code");
  assert.equal(url.searchParams.get("code_challenge_method"), "S256");
  assert.notEqual(url.searchParams.get("code_challenge"), "verifier");
});

test("signed ID token validates issuer, audience, nonce, tenant, domain and group completeness", async () => {
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const keys = { keys: [{ ...(await exportJWK(publicKey)), kid: "key" }] };
  const claim = {
    nonce: "nonce",
    hd: "company.example",
    tid: "organization",
    email: "user@company.example",
    email_verified: true,
    groups: ["reader"],
  };
  const signed = (changes = {}, iss = issuer, aud = "km-test") =>
    new SignJWT({ ...claim, ...changes })
      .setProtectedHeader({ alg: "RS256", kid: "key" })
      .setIssuer(iss)
      .setAudience(aud)
      .setSubject("stable-id")
      .setIssuedAt()
      .setExpirationTime("2m")
      .sign(privateKey);
  assert.deepEqual(
    await verifyOidcToken(config, await signed(), keys, "nonce"),
    { subject: "stable-id", email: "user@company.example", groups: ["reader"] },
  );
  for (const token of [
    signed({ nonce: "wrong" }),
    signed({ hd: "outside" }),
    signed({ tid: "outside" }),
    signed({ hasgroups: true }),
    signed({}, "https://idp.example.test/another"),
    signed({}, "https://wrong", "other"),
    signed({}, issuer, "another"),
  ])
    await assert.rejects(verifyOidcToken(config, await token, keys, "nonce"));
  assert.equal(
    (
      await verifyOidcToken(
        config,
        await signed({ email_verified: false }),
        keys,
        "nonce",
      )
    ).email,
    null,
  );
});

test("SAML requires exact response destination and a current signed bearer addressed to the ACS", () => {
  const now = Date.parse("2026-11-29T12:00:00Z");
  const response =
    '<s:Response xmlns:s="urn:oasis:names:tc:SAML:2.0:protocol" Destination="' +
    acs +
    '"/>';
  validateSamlEnvelope(response, acs);
  assert.throws(() => validateSamlEnvelope(response, acs + "/wrong"), {
    status: 401,
  });
  const assertion =
    '<s:Assertion xmlns:s="urn:oasis:names:tc:SAML:2.0:assertion" ID="_assertion"><s:Subject><s:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer"><s:SubjectConfirmationData Recipient="' +
    acs +
    '" InResponseTo="_request" NotOnOrAfter="2026-11-29T12:01:00Z"/></s:SubjectConfirmation></s:Subject></s:Assertion>';
  assert.equal(
    validateSignedRecipient(assertion, acs, "_request", now),
    "_assertion",
  );
  assert.throws(
    () => validateSignedRecipient(assertion, acs, "_another", now),
    { status: 401 },
  );
  assert.throws(
    () => validateSignedRecipient(assertion, acs, "_request", now + 100000),
    { status: 401 },
  );
  assert.throws(
    () => validateSignedRecipient(assertion, acs + "/wrong", "_request", now),
    { status: 401 },
  );
});

test("SAML finishes a genuinely signed assertion and rejects certificate, audience and correlation tampering", async () => {
  const { certificate, signedResponse } =
    await import("../scripts/federation/saml-fixture.mjs");
  const { samlFinish } =
    await import("../apps/api/dist/federation/protocol.js");
  const identity = certificate(),
    wrong = certificate();
  const args = {
    ...identity,
    issuer: "urn:km:idp:fixture",
    audience: "urn:km:sp:fixture",
    acs,
    request: "_request",
  };
  const c = configFrom("saml", {
    issuer: args.issuer,
    entry: "https://idp.example.test/saml",
    clientId: args.audience,
    certificates: [identity.cert],
    responseSigned: false,
  });
  const response = signedResponse(args);
  const finish = (body, config = c, request = args.request) =>
    samlFinish(config, acs, body, request, new Date().toISOString());
  assert.deepEqual((await finish(response)).principal, {
    subject: "stable-person",
    email: "federated@example.test",
    groups: ["readers"],
    session: "fixture-session",
  });
  await assert.rejects(finish(response, { ...c, certificates: [wrong.cert] }));
  await assert.rejects(finish(response, c, "_wrong"));
  await assert.rejects(
    finish(signedResponse({ ...args, audience: "urn:other:sp" })),
  );
});

test("OIDC exchanges the code with the original verifier and only the configured token endpoint", async (t) => {
  const { oidcFinish } =
    await import("../apps/api/dist/federation/protocol.js");
  const { publicKey, privateKey } = await generateKeyPair("RS256");
  const jwk = { ...(await exportJWK(publicKey)), kid: "rotation" };
  const encoded = await new SignJWT({
    nonce: "nonce",
    hd: "company.example",
    tid: "organization",
  })
    .setIssuer(issuer)
    .setAudience("km-test")
    .setSubject("original-subject")
    .setIssuedAt()
    .setExpirationTime("2m")
    .setProtectedHeader({ alg: "RS256", kid: "rotation" })
    .sign(privateKey);
  const called = [];
  t.mock.method(globalThis, "fetch", async (url, options) => {
    called.push(url.href);
    assert.equal(options.redirect, "error");
    if (url.href === config.tokenUrl) {
      assert.equal(options.method, "POST");
      assert.equal(options.body.get("code_verifier"), "same-verifier");
      assert.equal(options.body.get("redirect_uri"), acs);
      assert.equal(
        options.headers.Authorization,
        "Basic " + Buffer.from("km-test:synthetic-secret").toString("base64"),
      );
      assert.equal(options.body.has("client_secret"), false);
      return Response.json({ id_token: encoded });
    }
    assert.equal(url.href, config.jwksUrl);
    assert.equal(options.headers, undefined);
    return Response.json({ keys: [jwk] });
  });
  assert.equal(
    (
      await oidcFinish(
        { ...config, tokenAuth: "basic" },
        acs,
        "code",
        "nonce",
        "same-verifier",
        "synthetic-secret",
      )
    ).subject,
    "original-subject",
  );
  assert.deepEqual(called, [config.tokenUrl, config.jwksUrl]);
});
