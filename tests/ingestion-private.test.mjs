import assert from "node:assert/strict";
import { test } from "node:test";
import { providerAllows } from "../scripts/ingestion/private-provider.mjs";

test("Notion binds a person PAT to the exact live page and rejects bot, revocation and stale revision", async () => {
  const scope = {
    provider: "notion",
    principal: "person-1",
    target: "workspace",
    object: "a".repeat(32),
    version: "edited",
  };
  const delegate = {
    kind: "notion-pat",
    principal: scope.principal,
    token: "synthetic",
    expiresAt: Date.now() + 10000,
  };
  for (const outcome of ["ok", "bot", "other", "stale", "denied", "error"]) {
    const allowed = await providerAllows(
      scope,
      delegate,
      async (url, options) => {
        assert.equal(options.headers.Authorization, "Bearer synthetic");
        assert.equal(options.redirect, "error");
        if (url.endsWith("/users/me"))
          return Response.json({
            type: outcome === "bot" ? "bot" : "person",
            id: outcome === "other" ? "someone-else" : scope.principal,
          });
        if (outcome === "denied") return new Response(null, { status: 403 });
        if (outcome === "error") throw new Error("timeout");
        return Response.json({
          id: scope.object,
          last_edited_time: outcome === "stale" ? "next" : scope.version,
          archived: false,
          in_trash: false,
        });
      },
    );
    assert.equal(allowed, outcome === "ok");
  }
  assert.equal(
    await providerAllows(scope, { ...delegate, expiresAt: 0 }, () =>
      assert.fail(),
    ),
    false,
  );
});

test("GCS requires OAuth subject and data access to the exact generation", async () => {
  const scope = {
    provider: "gcs",
    principal: "subject",
    target: "private-bucket",
    object: "folder/item.md",
    version: "100",
  };
  const delegate = {
    kind: "google-oauth",
    principal: scope.principal,
    token: "synthetic",
    expiresAt: Date.now() + 10000,
  };
  for (const outcome of ["ok", "wrong-subject", "stale", "no-data"]) {
    const allowed = await providerAllows(
      scope,
      delegate,
      async (input, options) => {
        const url = new URL(input);
        if (url.pathname.endsWith("/userinfo"))
          return Response.json({
            sub: outcome === "wrong-subject" ? "other" : "subject",
          });
        if (url.searchParams.get("alt") === "media") {
          assert.equal(url.searchParams.get("generation"), "100");
          assert.equal(options.headers.Range, "bytes=0-0");
          return new Response(outcome === "ok" ? "x" : null, {
            status: outcome === "ok" ? 206 : 403,
            headers: { "x-goog-generation": "100" },
          });
        }
        return Response.json({
          bucket: scope.target,
          name: scope.object,
          generation: outcome === "stale" ? "101" : "100",
        });
      },
    );
    assert.equal(allowed, outcome === "ok");
  }
});

test("S3 requires a verified STS role, exact VersionId and successful conditional read", async () => {
  const scope = {
    provider: "s3",
    principal: "123456789012/AROAIDENTITY",
    target: "private",
    object: "a.md",
    version: JSON.stringify({ versionId: "v1", etag: '"etag"' }),
  };
  const delegate = {
    kind: "aws-session",
    principal: scope.principal,
    credentials: { sessionToken: "synthetic" },
    region: "us-east-1",
    expiresAt: Date.now() + 10000,
  };
  for (const outcome of ["ok", "wrong-role", "kms-denied", "stale"]) {
    const allowed = await providerAllows(
      scope,
      delegate,
      () => assert.fail(),
      () => ({
        async send(command) {
          if (command.constructor.name === "HeadObjectCommand")
            return {
              VersionId: outcome === "stale" ? "v2" : "v1",
              ETag: '"etag"',
            };
          assert.equal(command.input.VersionId, "v1");
          assert.equal(command.input.IfMatch, '"etag"');
          if (outcome === "kms-denied") throw new Error("KMS denied");
          return {
            VersionId: outcome === "stale" ? "v2" : "v1",
            ETag: '"etag"',
          };
        },
        destroy() {},
      }),
      () => ({
        async send() {
          return {
            Account: "123456789012",
            UserId: outcome === "wrong-role" ? "AROAOTHER:s" : "AROAIDENTITY:s",
            Arn: "arn:aws:sts::123456789012:assumed-role/fixture/s",
          };
        },
        destroy() {},
      }),
    );
    assert.equal(allowed, outcome === "ok");
  }
});
