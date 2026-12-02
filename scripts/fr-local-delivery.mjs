import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { createRequire } from "node:module";

const [phase, scratch] = process.argv.slice(2);
const file = scratch + "/state.json";
const email =
  phase === "legacy" ? "legacy@example.invalid" : "release@example.invalid";
const password =
  phase === "seed" || phase === "legacy"
    ? randomBytes(24).toString("base64url")
    : JSON.parse(readFileSync(file, "utf8")).password;

async function call(method, route, body, token) {
  const response = await fetch(process.env.KM_BASE_URL + "/v1" + route, {
    method,
    headers: {
      "Content-Type": "application/json",
      ...(token ? { Authorization: "Bearer " + token } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(15000),
  });
  const result = await response.json();
  assert.ok(
    response.ok,
    method + " " + route + " → " + response.status + " " + (result.title ?? ""),
  );
  return result;
}

async function login(orgHint) {
  return call("POST", "/sessions", { orgHint, email, password });
}

if (phase === "legacy") {
  const bootstrap = spawnSync(
    "bash",
    ["scripts/local.sh", "bootstrap", "Legacy", email, "Operador legado"],
    { cwd: scratch + "/old", input: password + "\n", encoding: "utf8" },
  );
  assert.equal(bootstrap.status, 0, bootstrap.stderr);
  const { tenant } = JSON.parse(bootstrap.stdout);
  const { accessToken } = await login(tenant);
  const { uri } = await call("POST", "/mfa/enroll", {}, accessToken);
  const { URI } = createRequire(
    new URL("../apps/api/package.json", import.meta.url),
  )("otpauth");
  const { recoveryCodes } = await call(
    "POST",
    "/mfa/confirm",
    { code: URI.parse(uri).generate() },
    accessToken,
  );
  writeFileSync(
    scratch + "/legacy.json",
    JSON.stringify({ tenant, email, password, recoveryCodes }),
    { mode: 0o600 },
  );
} else if (phase === "seed") {
  const bootstrap = spawnSync(
    "bash",
    ["scripts/local.sh", "bootstrap", "FR-01D", email, "FR-01D"],
    { cwd: scratch + "/old", input: password + "\n", encoding: "utf8" },
  );
  assert.equal(bootstrap.status, 0, bootstrap.stderr);
  const { tenant, member } = JSON.parse(bootstrap.stdout);
  const grant = spawnSync(
    "docker",
    [
      "compose",
      "--env-file",
      process.env.KM_ENV_FILE,
      "exec",
      "-T",
      "db",
      "psql",
      "-X",
      "-v",
      "ON_ERROR_STOP=1",
      "-v",
      "organization=" + tenant,
      "-v",
      "member=" + member,
      "-U",
      "km_bootstrap",
      "-d",
      "km",
    ],
    {
      input: readFileSync(
        new URL("../infra/workspace-grant.sql", import.meta.url),
        "utf8",
      ),
      encoding: "utf8",
    },
  );
  assert.equal(grant.status, 0, grant.stderr);
  const { accessToken: enrollmentToken } = await login(tenant);
  const { uri } = await call("POST", "/mfa/enroll", {}, enrollmentToken);
  const { URI } = createRequire(
    new URL("../apps/api/package.json", import.meta.url),
  )("otpauth");
  const { recoveryCodes } = await call(
    "POST",
    "/mfa/confirm",
    { code: URI.parse(uri).generate() },
    enrollmentToken,
  );
  const { challenge } = await login(tenant);
  const { accessToken } = await call("POST", "/mfa/challenge", {
    challenge,
    code: recoveryCodes[0],
  });
  const space = await call(
    "POST",
    "/wiki/spaces",
    { title: "FR-01D" },
    accessToken,
  );
  const imported = await call(
    "POST",
    "/wiki/import-jobs",
    {
      format: "markdown",
      spaceId: space.id,
      items: [{ title: "Manual", content: "Conteúdo anterior à atualização." }],
    },
    accessToken,
  );
  const result = await call(
    "GET",
    "/wiki/import-jobs/" + imported.id,
    undefined,
    accessToken,
  );
  const page = result.items[0].id;
  const data = Buffer.from("Anexo anterior à atualização.").toString("base64");
  const uploaded = await call(
    "POST",
    "/wiki/pages/" + page + "/attachments",
    { filename: "manual.txt", contentType: "text/plain", data },
    accessToken,
  );
  assert.equal(uploaded.scanState, "clean");
  const convo = await call("POST", "/conversations", {}, accessToken);
  writeFileSync(
    file,
    JSON.stringify({
      tenant,
      member,
      page,
      attachment: uploaded.id,
      data,
      conversation: convo.id,
      recoveryCode: recoveryCodes[1],
      password,
    }),
    { mode: 0o600 },
  );
} else {
  assert.equal(phase, "verify");
  const state = JSON.parse(readFileSync(file, "utf8"));
  const { challenge } = await login(state.tenant);
  assert.ok(challenge);
  const { accessToken } = await call("POST", "/mfa/challenge", {
    challenge,
    code: state.recoveryCode,
  });
  assert.equal(
    (await call("GET", "/me", undefined, accessToken)).tenant,
    state.tenant,
  );
  const page = "/wiki/pages/" + state.page;
  assert.equal(
    (await call("GET", page, undefined, accessToken)).content,
    "Conteúdo anterior à atualização.",
  );
  assert.equal(
    (
      await call(
        "GET",
        page + "/attachments/" + state.attachment,
        undefined,
        accessToken,
      )
    ).data,
    state.data,
  );
  assert.equal(
    (
      await call(
        "GET",
        "/conversations/" + state.conversation,
        undefined,
        accessToken,
      )
    ).id,
    state.conversation,
  );
  console.log(
    "Upgrade: login com MFA, página, bytes do anexo e conversa reabertos pela API",
  );
}
