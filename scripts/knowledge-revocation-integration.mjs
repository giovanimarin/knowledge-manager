import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { setTimeout } from "node:timers/promises";

const [mode, directory, identity, report] = process.argv.slice(2);
if (mode === "fixture") {
  const { createServer } = await import("node:http");
  const { chmodSync, existsSync, writeFileSync } = await import("node:fs");
  const socket = directory + "/generation-fixture.sock";
  createServer(async (req, res) => {
    try {
      assert.equal(req.url, "/api/generate");
      let bytes = "";
      for await (const part of req) bytes += part;
      const { question, instructions, evidence } = JSON.parse(
        JSON.parse(bytes).prompt,
      );
      if (question === "licença parental") {
        assert.deepEqual(instructions, {
          detail: "brief",
          format: "bullets",
          tone: "formal",
          language: "pt-BR",
        });
      }
      if (question === "registro de licença parental") {
        res.once("close", () => {
          if (!res.writableEnded)
            writeFileSync(directory + "/generation-aborted", "");
        });
        writeFileSync(directory + "/generation-started", "");
        for (
          let attempts = 0;
          attempts < 150 &&
          !res.destroyed &&
          !existsSync(directory + "/generation-release");
          attempts++
        )
          await setTimeout(40);
        if (res.destroyed) return;
        assert.ok(existsSync(directory + "/generation-release"));
      }
      const abstained =
        !evidence.length || /^ignore/i.test(evidence[0].content);
      res.end(
        JSON.stringify({
          response: JSON.stringify({
            disposition: abstained ? "abstained" : "partial",
            indices: abstained ? [] : [0],
          }),
          prompt_eval_count: 40,
          eval_count: 8,
        }),
      );
    } catch {
      res.writeHead(500).end();
    }
  }).listen(socket, () => chmodSync(socket, 0o666));
} else if (mode === "verify") {
  const { existsSync, writeFileSync } = await import("node:fs");
  const { tenant, adminA, adminB, adminMemberA, workerTenantB } = JSON.parse(
    readFileSync(identity, "utf8"),
  );
  const db = (statement) =>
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
        "-XAtq",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "km_bootstrap",
        "-d",
        "km",
        "-c",
        statement,
      ],
      { encoding: "utf8" },
    ).trim();
  const scope = db(
    `select id from km.wiki_spaces where tenant_id='${tenant}' and title='PKG-06 synthetic'`,
  );
  const memberB = db(
    `select id from km.memberships where tenant_id='${workerTenantB}' and admin`,
  );
  for (const [owner, member, actions] of [
    [tenant, adminMemberA, ["knowledge.govern"]],
    [workerTenantB, memberB, ["knowledge.govern"]],
  ]) {
    const role = randomUUID();
    db(`insert into km.identity_roles(tenant_id,id,name,actions) values('${owner}','${role}','Synthetic usage auditor',array['${actions.join("','")}']);
       insert into km.identity_grants(tenant_id,id,role_id,member_id,effect) values('${owner}',gen_random_uuid(),'${role}','${member}','allow');`);
  }
  const scopedGrant = randomUUID(),
    scopedRole = randomUUID();
  db(`insert into km.identity_roles(tenant_id,id,name,actions) values('${tenant}','${scopedRole}','Synthetic reader',array['content.read','knowledge.query']);
  insert into km.identity_grants(tenant_id,id,role_id,member_id,resource_id,effect) values('${tenant}','${scopedGrant}','${scopedRole}','${adminMemberA}','${scope}','allow');`);
  // Space management requires explicit scoped governance as well as tenant governance.
  async function call(method, path, body, token = adminA, status = 200) {
    const response = await fetch(process.env.KM_BASE_URL + "/v1" + path, {
      method,
      signal: AbortSignal.timeout(18000),
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    assert.equal(response.status, status, method + " " + path);
    return response.json();
  }
  let spaceRevision;
  for (const payload of [
    { preferences: { language: "pt-BR" } },
    {
      scope: "space",
      scopeId: scope,
      preferences: { language: "en", tone: "formal" },
    },
    { scope: "channel", preferences: { tone: "neutral", format: "bullets" } },
  ]) {
    const revision = await call("POST", "/instruction-revisions", payload);
    await call(
      "POST",
      "/instruction-revisions/" + revision.id + "/activate",
      {},
    );
    if (payload.scope === "space") spaceRevision = revision.id;
  }
  await call(
    "GET",
    "/instruction-revisions/" + spaceRevision,
    null,
    adminB,
    404,
  );
  const profile = await call("POST", "/provider-profiles", {
    model: "fixture",
  });
  await call(
    "POST",
    "/provider-profiles/" + profile.id + "/connection-tests",
    {},
  );
  const evaluation = await call("POST", "/evaluation-runs", {
    profileId: profile.id,
  });
  assert.equal(evaluation.metrics.evidenceMode, "stub");
  assert.equal(evaluation.metrics.passed, true);
  await call("POST", "/evaluation-runs/" + evaluation.id + "/approve", {});
  await call("POST", "/provider-profiles/" + profile.id + "/activate", {});
  const common = { scope, preferences: { detail: "brief", format: "prose" } };
  const ask = (question) =>
    call("POST", "/knowledge/answers", { ...common, question });
  const first = await ask("licença parental");
  assert.ok(first.citations.length);
  assert.deepEqual(first.usage, { input: 40, output: 8 });
  assert.deepEqual((await ask("licença parental")).usage, {
    input: 0,
    output: 0,
    cacheHit: true,
  });
  const pending = ask("registro de licença parental");
  try {
    for (
      let attempt = 0;
      attempt < 150 && !existsSync(directory + "/generation-started");
      attempt++
    )
      await setTimeout(40);
    assert.ok(existsSync(directory + "/generation-started"));
    db(`begin; delete from km.identity_grants where id='${scopedGrant}';
       update km.organizations set policy_epoch=policy_epoch+1 where tenant_id='${tenant}'; commit;`);
    for (
      let attempt = 0;
      attempt < 100 && !existsSync(directory + "/generation-aborted");
      attempt++
    )
      await setTimeout(40);
    assert.ok(existsSync(directory + "/generation-aborted"));
  } finally {
    writeFileSync(directory + "/generation-release", "");
  }
  assert.deepEqual(await pending, {
    state: "abstained",
    answer: [],
    citations: [],
  });
  await call(
    "GET",
    first.citations[0].href.replace(/^\/v1/, ""),
    null,
    adminA,
    404,
  );
  const owned = await call("GET", "/knowledge/usage");
  const foreign = await call("GET", "/knowledge/usage", null, adminB);
  const stub = owned.find((row) => row.evidence_mode === "stub");
  const cache = owned.find((row) => row.evidence_mode === "cache");
  assert.equal(Number(stub.model_calls), 1);
  assert.equal(Number(stub.input_tokens), 40);
  assert.equal(Number(stub.output_tokens), 8);
  assert.equal(Number(cache.cache_hits), 1);
  assert.equal(Number(cache.input_tokens), 0);
  assert.ok(Number(stub.latency_ms) > 0);
  assert.ok(
    foreign.length > 0 &&
      foreign.every((row) => row.evidence_mode === "no-model"),
  );
  const evidence = {
    evidenceMode: "stub",
    evaluation: evaluation.metrics,
    revokedDuringGeneration: true,
    providerSocketClosedBeforeResponse: true,
    crossTenantInstructionDenied: true,
    tenantUsageIsolated: true,
    cacheHitTokens: 0,
  };
  writeFileSync(report, JSON.stringify(evidence, null, 2) + "\n");
  console.log(JSON.stringify(evidence));
} else throw new Error("Expected fixture or verify");
