import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";

const [fixturePath, reportPath, phase] = process.argv.slice(2);
const { adminA, adminB } = JSON.parse(readFileSync(fixturePath, "utf8"));
const base = process.env.KM_BASE_URL;
assert.ok(base && /^http:\/\/127\.0\.0\.1:\d+$/.test(base));

async function call(method, route, body, options = {}) {
  const response = await fetch(base + "/v1" + route, {
    method,
    redirect: "error",
    headers: {
      Authorization: "Bearer " + (options.token ?? adminA),
      "Content-Type": "application/json",
      ...(options.key ? { "Idempotency-Key": options.key } : {}),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    signal: AbortSignal.timeout(options.timeout ?? 12000),
  });
  assert.ok(
    options.status ? response.status === options.status : response.ok,
    method + " " + route + " → " + response.status,
  );
  return options.stream ? response.text() : response.json();
}

if (phase === "--after-restart") {
  const saved = JSON.parse(readFileSync(reportPath, "utf8"));
  const page = await call("GET", "/wiki/pages/" + saved.page);
  assert.equal(page.title, saved.title);
  const reopened = await call("GET", "/conversations/" + saved.conversation);
  assert.ok(reopened.turns.some((turn) => turn.id === saved.turn));
  const citation = await call("GET", saved.citation.slice(3));
  assert.equal(citation.pageId, saved.page);
  saved.persistedAfterRestart = true;
  writeFileSync(reportPath, JSON.stringify(saved, null, 2) + "\n");
  console.log("FR-01C: publicação, conversa e citação preservadas após reinício");
} else {
  const source = "docs/packages/PKG-01-runbook.md";
  const sourceText = readFileSync(source, "utf8");
  const passage = sourceText.match(/A migração usa advisory lock, transação e checksum\./)?.[0];
  assert.ok(passage);
  const title = "Conhecimento real — migração local";
  const space = await call("POST", "/wiki/spaces", {
    title: "FR-01C validação local",
  });
  const imported = await call("POST", "/wiki/import-jobs", {
    format: "markdown",
    spaceId: space.id,
    items: [{ title, content: passage }],
  });
  const manifest = await call("GET", "/wiki/import-jobs/" + imported.id);
  const page = manifest.items[0].id;
  const published = await call("GET", "/wiki/pages/" + page);
  assert.equal(published.content, passage);
  await call("POST", "/editor/pages/" + page + "/publication", {
    expectedRevision: published.revision,
  });
  const question = "O que a migração usa?";
  const query = new URLSearchParams({ q: question, scope: space.id, mode: "hybrid" });
  let indexed = false;
  for (let attempt = 0; attempt < 60; attempt++) {
    const search = await call("GET", "/search?" + query);
    indexed = search.results.some(({ pageId }) => pageId === page);
    if (indexed) break;
    await setTimeout(1000);
  }
  assert.ok(indexed, "Published document must become searchable");
  const model = process.env.KM_FR_MODEL_TAG;
  const report = {
    model,
    manifestDigest: process.env.KM_FR_MODEL_DIGEST,
    license: "Apache-2.0",
    source,
    sourceSha256: createHash("sha256").update(sourceText).digest("hex"),
    title,
    page,
    persistedAfterRestart: false,
  };
  const update = (values) => {
    Object.assign(report, values);
    writeFileSync(reportPath, JSON.stringify(report, null, 2) + "\n");
  };
  update({ indexed });
  const profile = await call("POST", "/provider-profiles", {
    model,
    provider: "ollama",
    scope: "space",
    scopeId: space.id,
    settings: { timeoutMs: 12000, temperature: 0, maxOutputTokens: 96 },
  });
  const profileRoute = "/provider-profiles/" + profile.id;
  await call("POST", profileRoute + "/connection-tests", {});
  const evaluation = await call("POST", "/evaluation-runs", {
    profileId: profile.id,
  }, { timeout: 90000 });
  update({ evaluation: evaluation.metrics });
  assert.equal(evaluation.metrics.evidenceMode, "unverified-provider");
  assert.ok(evaluation.metrics.inputTokens > 0 && evaluation.metrics.outputTokens > 0);
  assert.equal(evaluation.metrics.passed, true, JSON.stringify(evaluation.metrics));
  await call("POST", "/evaluation-runs/" + evaluation.id + "/approve", {});
  await call("POST", profileRoute + "/activate", {});
  const answer = await call("POST", "/knowledge/answers", {
    question,
    scope: space.id,
    mode: "hybrid",
  }, { timeout: 25000 });
  assert.equal(answer.model_revision, profile.id);
  assert.ok(answer.usage?.input > 0 && answer.usage?.output > 0);
  assert.ok(answer.answer.some(({ text }) => text.includes("advisory lock")));
  const citation = answer.citations.find(({ pageId }) => pageId === page)?.href;
  assert.ok(citation?.startsWith("/v1/knowledge/citations/"));
  await call("GET", citation.slice(3), undefined, { token: adminB, status: 404 });
  const resolved = await call("GET", citation.slice(3));
  assert.equal(resolved.pageId, page);

  const conversation = (await call("POST", "/conversations", {})).id;
  const turn = (await call("POST", "/conversations/" + conversation + "/turns", {
    scope: space.id, mode: "hybrid", message: question,
  }, { key: randomUUID(), status: 202 })).turnId;
  const stream = await call("GET", "/turns/" + turn + "/events", undefined, {
    stream: true, timeout: 25000,
  });
  assert.match(stream, /"type":"delta"/);
  assert.match(stream, /"type":"citation"/);
  assert.ok(stream.includes(page));
  assert.match(stream, /"type":"completed"/);
  await call("GET", "/turns/" + turn + "/events", undefined, {
    token: adminB, status: 404, stream: true,
  });
  update({ usage: answer.usage, conversation, turn, citation, tenantIsolation: true });
  console.log("FR-01C: inferência local, fonte publicada, citação e SSE comprovados");
}
