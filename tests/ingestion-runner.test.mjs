import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  connectorCommand,
  runConnector,
} from "../scripts/ingestion/runner.mjs";

const binding = {
  provider: "github",
  target: "owner/repo",
  revision: "main",
  source: randomUUID(),
  base: "http://127.0.0.1:3000",
  clientId: randomUUID(),
  clientSecret: "private-client",
};

test("operator runner renews the C1 session and dispatches only a selected adapter", async () => {
  const events = [];
  await runConnector(binding, {
    request: async (url, options) => {
      assert.equal(url, "http://127.0.0.1:3000/v1/oauth/token");
      assert.equal(options.redirect, "error");
      assert.equal(JSON.parse(options.body).client_secret, "private-client");
      events.push("mint");
      return Response.json({ access_token: "new-session" });
    },
    execute: async (args, env) => {
      assert.deepEqual(args, [
        "ingest-git.mjs",
        "github",
        "owner/repo",
        "main",
        binding.source,
      ]);
      assert.equal(env.KM_SOURCE_SESSION, "new-session");
      assert.ok(!Object.values(env).includes(binding.clientSecret));
      events.push("run");
    },
  });
  assert.deepEqual(events, ["mint", "run"]);
});

test("invalid destinations and denied C1 issuance do not start a connector", async () => {
  const never = async () => assert.fail("must not dispatch");
  await assert.rejects(
    runConnector(
      { ...binding, base: "http://external.invalid" },
      { request: never, execute: never },
    ),
    /HTTPS/,
  );
  await assert.rejects(
    runConnector(binding, {
      request: async () => new Response(null, { status: 403 }),
      execute: never,
    }),
    /denied/,
  );
  assert.throws(
    () => connectorCommand({ ...binding, provider: "../../root" }),
    /Unsupported/,
  );
  assert.throws(
    () =>
      connectorCommand({
        ...binding,
        provider: "rest",
        target: "https://user:secret@host.invalid",
        mode: "catalog",
      }),
    /Invalid/,
  );
});
