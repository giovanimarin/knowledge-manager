import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { createHash, randomBytes, randomUUID } from "node:crypto";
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
      const modelRequest = JSON.parse(bytes);
      const { prompt } = modelRequest;
      if (modelRequest.system.includes("general information")) {
        assert.deepEqual(Object.keys(JSON.parse(prompt)), ["question"]);
        res.end(
          JSON.stringify({
            response: "General supplement",
            prompt_eval_count: 4,
            eval_count: 2,
          }),
        );
        return;
      }
      if (modelRequest.format.properties.supported) {
        // The second reading. Zero counts keep the usage of the first call.
        res.end(
          JSON.stringify({
            response: JSON.stringify({ supported: true, answers: true }),
            prompt_eval_count: 0,
            eval_count: 0,
          }),
        );
        return;
      }
      const question = prompt.slice(
        prompt.lastIndexOf("Pergunta: ") + "Pergunta: ".length,
      );
      const instructions = JSON.parse(
        /^Preferências: (.*)$/m.exec(prompt)?.[1] ?? "null",
      );
      const [excerpt] = [
        ...prompt.matchAll(/<trecho numero="0"[^>]*>\n([\s\S]*?)\n<\/trecho>/g),
      ].map((match) => match[1]);
      if (question === "licença parental") {
        assert.deepEqual(instructions, {
          detail: "brief",
          format: "bullets",
          tone: "formal",
          language: "pt-BR",
        });
      }
      if (
        question === "registro de licença parental" ||
        question === "prazo de licença parental" ||
        question === "duração de licença parental" ||
        question === "cancelar de licença parental" ||
        question === "sessão de licença parental"
      ) {
        const trace = directory + "/" + question.split(" ")[0];
        res.once("close", () => {
          if (!res.writableEnded) writeFileSync(trace + "-aborted", "");
        });
        writeFileSync(trace + "-started", "");
        for (
          let attempts = 0;
          attempts < 150 && !res.destroyed && !existsSync(trace + "-release");
          attempts++
        )
          await setTimeout(40);
        if (res.destroyed) return;
        assert.ok(existsSync(trace + "-release"));
      }
      const abstained = !excerpt || /^ignore/i.test(excerpt);
      res.end(
        JSON.stringify({
          response: JSON.stringify({
            statements: abstained
              ? []
              : [{ source: 0, quote: excerpt, text: excerpt }],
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
    const tested = await call(
      "POST",
      "/instruction-revisions/" + revision.id + "/tests",
      {},
    );
    assert.equal(tested.valid, true);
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
  const remoteCredential = "synthetic-write-only";
  const draft = await call("POST", "/provider-profiles", {
    provider: "openai",
    model: "synthetic-model",
    credential: remoteCredential,
    scope: "space",
    scopeId: scope,
  });
  assert.match(draft.credential_fingerprint, /^[a-f0-9]{16}$/);
  assert.equal(draft.credential_ciphertext, undefined);
  const edited = await call("PATCH", "/provider-profiles/" + draft.id, {
    credential: "synthetic-rotated",
    settings: { maxOutputTokens: 256 },
  });
  assert.notEqual(edited.credential_fingerprint, draft.credential_fingerprint);
  const [detail] = await call("GET", "/provider-profiles/" + draft.id);
  assert.equal(detail.credential_ciphertext, undefined);
  assert.equal(detail.settings.maxOutputTokens, 256);
  await call("GET", "/provider-profiles/" + draft.id, null, adminB, 404);
  await call(
    "POST",
    "/provider-profiles/" + draft.id + "/connection-tests",
    {},
    adminA,
    409,
  );
  await call("DELETE", "/provider-profiles/" + draft.id);
  const restored = await call(
    "POST",
    "/provider-profiles/" + draft.id + "/restore",
    {},
  );
  assert.equal(restored.state, "draft");
  assert.equal(restored.restored_from, draft.id);
  assert.equal(restored.credential_fingerprint, null);
  const profile = await call("POST", "/provider-profiles", {
    model: "fixture",
    settings: { allowGeneralComplement: true },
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
  async function revokeDuringGeneration(trace, pending, revoke) {
    const waitFor = async (phase) => {
      const marker = directory + "/" + trace + "-" + phase;
      for (let attempt = 0; attempt < 100 && !existsSync(marker); attempt++)
        await setTimeout(40);
      assert.ok(existsSync(marker), trace + " " + phase);
    };
    try {
      await waitFor("started");
      await revoke();
      await waitFor("aborted");
    } finally {
      writeFileSync(directory + "/" + trace + "-release", "");
    }
    return pending;
  }
  assert.deepEqual(
    await revokeDuringGeneration(
      "registro",
      ask("registro de licença parental"),
      () => {
        db(`begin; delete from km.identity_grants where id='${scopedGrant}';
       update km.organizations set policy_epoch=policy_epoch+1 where tenant_id='${tenant}'; commit;`);
      },
    ),
    { state: "abstained", answer: [], citations: [] },
  );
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
  assert.equal(stub.model_revision, profile.id);
  assert.equal(stub.provider, "ollama");
  assert.ok(
    foreign.length > 0 &&
      foreign.every((row) => row.evidence_mode === "no-model"),
  );
  // The original scoped grant was withdrawn above, so the general route also denies.
  await call(
    "POST",
    "/knowledge/general",
    { scope, question: "General question" },
    adminA,
    403,
  );
  const ephemeralId = randomUUID();
  const ephemeral = tenant + ".a." + randomBytes(32).toString("base64url");
  const digest = createHash("sha256").update(ephemeral).digest("hex");
  db(`insert into km.identity_grants(tenant_id,id,role_id,member_id,resource_id,effect)
       values('${tenant}','${scopedGrant}','${scopedRole}','${adminMemberA}','${scope}','allow');
     insert into km.session_families(tenant_id,id,member_id,access_digest,refresh_digest,access_until,expires_at)
       values('${tenant}','${ephemeralId}','${adminMemberA}','${digest}','${randomUUID()}',now()+interval '5 min',now()+interval '5 min');`);
  const general = await call("POST", "/knowledge/general", {
    scope,
    question: "General question",
  });
  assert.deepEqual(general, {
    source: "general",
    text: "General supplement",
    usage: { input: 4, output: 2 },
    citations: [],
  });
  try {
    const pending = call(
      "POST",
      "/knowledge/answers",
      { ...common, question: "prazo de licença parental" },
      ephemeral,
      401,
    );
    const rejected = await revokeDuringGeneration("prazo", pending, () => {
      db(`update km.session_families set revoked_at=now()
        where tenant_id='${tenant}' and id='${ephemeralId}'`);
    });
    assert.equal(rejected.status, 401);
    assert.equal(rejected.citations, undefined);
  } finally {
    db(`delete from km.identity_grants where id='${scopedGrant}';
        delete from km.session_families where tenant_id='${tenant}' and id='${ephemeralId}'`);
  }
  const budgetProof = execFileSync(
    "docker",
    [
      "compose",
      "--env-file",
      process.env.KM_ENV_FILE,
      "exec",
      "-T",
      "api",
      "node",
      "--input-type=module",
      "-",
      tenant,
      workerTenantB,
    ],
    {
      encoding: "utf8",
      input: `
      import assert from "node:assert/strict";
      import { Dependencies, sql } from "/app/api/node_modules/@km/foundation/dist/index.js";
      import { modelBudget } from "/app/api/dist/knowledge/admission.js";
      const db = new Dependencies();
      const [a, b] = process.argv.slice(2);
      try {
        const reserveA = modelBudget(db, a), reserveB = modelBudget(db, b);
        const attempts = await Promise.allSettled([reserveA(6, 10), reserveA(6, 10)]);
        assert.equal(attempts.filter(({ status }) => status === "fulfilled").length, 1);
        assert.equal(attempts.find(({ status }) => status === "rejected").reason.status, 429);
        await reserveB(8, 10);
        await assert.rejects(reserveA(5, 10), { status: 429 });
        for (const [tenant, units] of [[a, 6], [b, 8]]) {
          const rows = await db.inTenant(tenant, tx => sql\`select reserved_units from km.knowledge_model_budget\`.execute(tx));
          assert.deepEqual(rows.rows.map(row => Number(row.reserved_units)), [units]);
        }
        console.log("budget-isolated");
      } finally { await db.close(); }
    `,
    },
  );
  assert.equal(budgetProof.trim(), "budget-isolated");
  const serviceId = randomUUID();
  const serviceGrant = randomUUID();
  const token = tenant + ".s." + randomBytes(32).toString("base64url");
  const tokenDigest = createHash("sha256").update(token).digest("hex");
  db(`insert into km.service_clients(tenant_id,id,name,secret_digest,expires_at)
       values('${tenant}','${serviceId}','Scoped RAG fixture','${randomUUID()}',now()+interval '5 min');
     insert into km.service_tokens(tenant_id,client_id,digest,expires_at)
       values('${tenant}','${serviceId}','${tokenDigest}',now()+interval '5 min');
     insert into km.identity_grants(tenant_id,id,role_id,client_id,resource_id,effect)
       values('${tenant}','${serviceGrant}','${scopedRole}','${serviceId}','${scope}','allow');`);
  const servicePending = call(
    "POST",
    "/knowledge/answers",
    { ...common, question: "duração de licença parental" },
    token,
    401,
  );
  const revoked = await revokeDuringGeneration(
    "duração",
    servicePending,
    () => {
      db(
        `delete from km.service_tokens where tenant_id='${tenant}' and digest='${tokenDigest}'`,
      );
    },
  );
  assert.equal(revoked.status, 401);
  assert.equal(revoked.citations, undefined);
  db(`insert into km.identity_grants(tenant_id,id,role_id,member_id,resource_id,effect)
    values('${tenant}','${scopedGrant}','${scopedRole}','${adminMemberA}','${scope}','allow');`);
  const chat = await call("POST", "/conversations", {
    title: "Cancellation lab",
  });
  const posted = await fetch(
    process.env.KM_BASE_URL + "/v1/conversations/" + chat.id + "/turns",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + adminA,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({ scope, message: "cancelar de licença parental" }),
      signal: AbortSignal.timeout(10000),
    },
  );
  assert.equal(posted.status, 202);
  const { turnId } = await posted.json();
  await revokeDuringGeneration("cancelar", Promise.resolve(), async () => {
    const status = await call("DELETE", "/turns/" + turnId + "/generation");
    assert.equal(status.state, "cancelled");
  });
  const cancelled = await fetch(
    process.env.KM_BASE_URL + "/v1/turns/" + turnId + "/events",
    {
      headers: { Authorization: "Bearer " + adminA },
      signal: AbortSignal.timeout(10000),
    },
  );
  assert.equal(cancelled.status, 200);
  const data = await cancelled.text();
  assert.match(data, /"type":"cancelled"/);
  assert.doesNotMatch(data, /"type":"citation"|"type":"delta"/);
  await call("DELETE", "/conversations/" + chat.id);
  const chatSession = randomUUID();
  const chatToken = tenant + ".a." + randomBytes(32).toString("base64url");
  const chatDigest = createHash("sha256").update(chatToken).digest("hex");
  db(`insert into km.session_families(tenant_id,id,member_id,access_digest,refresh_digest,access_until,expires_at)
        values('${tenant}','${chatSession}','${adminMemberA}','${chatDigest}','${randomUUID()}',now()+interval '5 min',now()+interval '5 min');`);
  const protectedChat = await call(
    "POST",
    "/conversations",
    { title: "Session revocation lab" },
    chatToken,
  );
  const protectedTurn = await fetch(
    process.env.KM_BASE_URL +
      "/v1/conversations/" +
      protectedChat.id +
      "/turns",
    {
      method: "POST",
      headers: {
        Authorization: "Bearer " + chatToken,
        "Content-Type": "application/json",
        "Idempotency-Key": randomUUID(),
      },
      body: JSON.stringify({ scope, message: "sessão de licença parental" }),
      signal: AbortSignal.timeout(10000),
    },
  );
  assert.equal(protectedTurn.status, 202);
  const protectedId = (await protectedTurn.json()).turnId;
  const eventUrl =
    process.env.KM_BASE_URL + "/v1/turns/" + protectedId + "/events";
  const active = await fetch(eventUrl, {
    headers: { Authorization: "Bearer " + chatToken },
    signal: AbortSignal.timeout(12000),
  });
  assert.equal(active.status, 200);
  const activeStream = active.text();
  await revokeDuringGeneration("sessão", Promise.resolve(), () =>
    db(`update km.session_families set revoked_at=now()
    where tenant_id='${tenant}' and id='${chatSession}'`),
  );
  const streamBody = await activeStream;
  assert.match(streamBody, /event: revoked/);
  assert.doesNotMatch(streamBody, /"type":"delta"|"type":"citation"/);
  assert.equal(
    (
      await fetch(eventUrl, {
        headers: { Authorization: "Bearer " + chatToken },
      })
    ).status,
    401,
  );
  await call("DELETE", "/conversations/" + protectedChat.id);
  db(
    `delete from km.session_families where tenant_id='${tenant}' and id='${chatSession}'`,
  );

  db(`delete from km.identity_grants where id='${scopedGrant}'`);
  const evidence = {
    evidenceMode: "stub",
    evaluation: evaluation.metrics,
    revokedDuringGeneration: true,
    providerSocketClosedBeforeResponse: true,
    sessionRevokedDuringGeneration: true,
    serviceCredentialRevokedDuringGeneration: true,
    chatCancellationAfterProviderDispatch: true,
    chatStreamClosesAfterSessionRevocation: true,
    concurrentBudgetReservedAndTenantIsolated: true,
    generalOutputIsolatedFromCorporateCitations: true,
    crossTenantInstructionDenied: true,
    tenantUsageIsolated: true,
    cacheHitTokens: 0,
  };
  writeFileSync(report, JSON.stringify(evidence, null, 2) + "\n");
  console.log(JSON.stringify(evidence));
} else throw new Error("Expected fixture or verify");
