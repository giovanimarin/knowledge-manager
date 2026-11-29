import { test } from "node:test";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, chmod, symlink, writeFile, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  delegationBroker,
  readPolicy,
} from "../scripts/ingestion/delegation.mjs";

const time = 1700000000000;
const scope = {
  tenant: randomUUID(),
  source: randomUUID(),
  member: randomUUID(),
  provider: "gcs",
  target: "km-pkg05-example",
  object: "synthetic/doc",
  version: "12",
  principal: "person",
  policy: "22",
  credentialVersion: 7,
};
const google = {
  scope,
  kind: "google-oauth",
  token: "synthetic",
  expiresAt: time + 200000,
};

test("delegation binds every scope field, rejects replay and observes local removal", async () => {
  let grants = [google];
  const lease = delegationBroker({
    policy: async () => ({ version: 1, grants }),
    now: () => time,
  });
  const challenge = randomUUID();
  const granted = await lease({ scope, challenge });
  assert.equal(granted.challenge, challenge);
  assert.deepEqual(granted.scope, scope);
  assert.equal(granted.expiresAt, time + 60000);
  await assert.rejects(lease({ scope, challenge }), /replay/);
  const changes = {
    tenant: randomUUID(),
    source: randomUUID(),
    member: randomUUID(),
    target: "other",
    object: "other",
    version: "13",
    principal: "other",
    policy: "23",
    credentialVersion: 8,
  };
  for (const [key, value] of Object.entries(changes))
    await assert.rejects(
      lease({ scope: { ...scope, [key]: value }, challenge: randomUUID() }),
      /denied/,
    );
  grants = [google, google];
  await assert.rejects(lease({ scope, challenge: randomUUID() }), /denied/);
  grants = [];
  await assert.rejects(lease({ scope, challenge: randomUUID() }), /denied/);
});

test("S3 needs the exact account, exact object and temporary credentials; a concurrent policy change denies issuance", async () => {
  const s3 = {
    ...scope,
    provider: "s3",
    principal: "123456789012/AROATEST",
    version: '{"versionId":"v","etag":"\\"e\\""}',
  };
  const grant = {
    scope: s3,
    kind: "aws-role",
    roleArn: "arn:aws:iam::123456789012:role/km-proof",
    region: "us-east-1",
    expiresAt: time + 100000,
  };
  let grants = [grant];
  const credentials = {
    AccessKeyId: "fake",
    SecretAccessKey: "fake",
    SessionToken: "temporary",
    Expiration: new Date(time + 30000),
  };
  const request = { scope: s3, challenge: randomUUID() };
  const options = {
    policy: async () => ({ version: 1, grants }),
    now: () => time,
  };
  const allowed = await delegationBroker({
    ...options,
    assume: async () => credentials,
  })(request);
  assert.equal(allowed.kind, "aws-session");
  assert.equal(allowed.expiresAt, time + 30000);
  await assert.rejects(
    delegationBroker({
      ...options,
      assume: async () => {
        grants = [];
        return credentials;
      },
    })(request),
    /changed/,
  );
  grants = [{ ...grant, roleArn: "arn:aws:iam::000000000000:role/wrong" }];
  await assert.rejects(
    delegationBroker({
      ...options,
      assume: async () => assert.fail("must not exchange"),
    })(request),
    /Unsafe/,
  );
  const wildcard = { ...s3, object: "synthetic/*" };
  grants = [{ ...grant, scope: wildcard }];
  await assert.rejects(
    delegationBroker({
      ...options,
      assume: async () => assert.fail("must not exchange"),
    })({ scope: wildcard, challenge: randomUUID() }),
    /Unsafe/,
  );
});

test("policy secrets must be private regular files", async (t) => {
  const dir = await mkdtemp(join(tmpdir(), "km-delegation-"));
  t.after(() => rm(dir, { recursive: true }));
  const path = join(dir, "policy.json");
  await writeFile(path, '{"version":1,"grants":[]}', { mode: 0o600 });
  assert.deepEqual(await readPolicy(path), { version: 1, grants: [] });
  await symlink(path, join(dir, "link.json"));
  await assert.rejects(readPolicy(join(dir, "link.json")));
  await chmod(path, 0o644);
  await assert.rejects(readPolicy(path), /private regular file/);
});

test("broker daemon exchanges a scoped lease over its Unix socket", async (t) => {
  const { spawn } = await import("node:child_process");
  const { request } = await import("node:http");
  const { setTimeout } = await import("node:timers/promises");
  const { stat } = await import("node:fs/promises");
  const { fileURLToPath } = await import("node:url");
  const dir = await mkdtemp(join(tmpdir(), "km-broker-daemon-"));
  const path = join(dir, "policy.json"),
    socket = join(dir, "broker.sock");
  await writeFile(
    path,
    JSON.stringify({
      version: 1,
      grants: [{ ...google, expiresAt: Date.now() + 60000 }],
    }),
    { mode: 0o600 },
  );
  const entry = fileURLToPath(
    new URL("../scripts/ingest-delegation-broker.mjs", import.meta.url),
  );
  const child = spawn(process.execPath, [entry, socket, path], {
    stdio: "ignore",
  });
  const exit = new Promise((resolve) => child.once("exit", resolve));
  t.after(async () => {
    child.kill("SIGTERM");
    await exit;
    await rm(dir, { recursive: true });
  });
  let ready = false;
  for (let i = 0; i < 60 && !ready; i++) {
    ready = await stat(socket).then(
      (info) => info.isSocket() && (info.mode & 0o777) === 0o660,
      () => false,
    );
    if (!ready) await setTimeout(25);
  }
  assert.ok(ready);
  const body = JSON.stringify({ scope, challenge: randomUUID() });
  const call = () =>
    new Promise((resolve, reject) => {
      const req = request(
        {
          socketPath: socket,
          path: "/lease",
          method: "POST",
          signal: AbortSignal.timeout(1000),
        },
        (r) => {
          let data = "";
          r.setEncoding("utf8").on("data", (chunk) => (data += chunk));
          r.on("end", () => resolve({ status: r.statusCode, data }));
          r.on("error", reject);
        },
      );
      req.on("error", reject);
      req.end(body);
    });
  const issued = await call();
  assert.equal(issued.status, 200);
  assert.equal(JSON.parse(issued.data).principal, scope.principal);
  assert.equal((await call()).status, 403);
});
