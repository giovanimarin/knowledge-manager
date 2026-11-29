import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import {
  benchmark,
  validate,
} from "../scripts/knowledge-evidence/benchmark.mjs";
import { percentiles } from "../scripts/knowledge-evidence/metrics.mjs";
import { evaluate } from "../scripts/knowledge-evidence/evaluate.mjs";

const corpus = JSON.parse(
  readFileSync(
    new URL(
      "../contracts/fixtures/knowledge/independent-v1.json",
      import.meta.url,
    ),
  ),
);
const config = {
  concurrency: 3,
  rounds: 2,
  workloads: [
    {
      id: "read",
      stage: "api-read",
      cache: "unknown",
      filters: "unfiltered",
      path: "/v1/wiki/pages/abc",
      tokens: Array(3).fill("synthetic-do-not-log"),
    },
    {
      id: "search",
      stage: "retrieval",
      cache: "warm",
      filters: "filtered",
      path: "/v1/search?q=synthetic&tag=test",
      tokens: Array(3).fill("synthetic-do-not-log"),
    },
  ],
};
const observation = (c) => ({
  id: c.id,
  retrieved: [...c.relevant],
  state: c.relevant.length ? "partial" : "abstained",
  answer: c.relevant.length ? "Synthetic test response" : "",
  citations: c.relevant.map((documentId) => ({
    documentId,
    resolved: true,
    publicationCurrent: true,
  })),
});

test("nearest-rank metrics retain denominators and unknown empty values", () => {
  assert.deepEqual(percentiles([]), {
    n: 0,
    p50Ms: null,
    p95Ms: null,
    p99Ms: null,
  });
  assert.deepEqual(percentiles([4, 1, 3, 2]), {
    n: 4,
    p50Ms: 2,
    p95Ms: 4,
    p99Ms: 4,
  });
  assert.throws(() => percentiles([NaN]));
});

test("bounded concurrency, stage separation, errors and secret redaction", async () => {
  let active = 0,
    peak = 0;
  const report = await benchmark(config, async (row) => {
    active++;
    peak = Math.max(active, peak);
    await Promise.resolve();
    active--;
    if (row.id === "search") throw new Error(row.token);
    return 200;
  });
  assert.equal(peak, 3);
  assert.equal(report.samples.length, 12);
  assert.equal(report.groups[0].successLatency.n, 6);
  assert.equal(report.groups[1].failures, 6);
  assert.equal(report.groups[1].successLatency.p95Ms, null);
  assert.equal(report.acceptance, "blocked");
  assert.ok(!JSON.stringify(report).includes("synthetic-do-not-log"));
  assert.ok(!JSON.stringify(report).includes("q=synthetic"));
});

test("invalid campaigns cannot send writes, arbitrary URLs or mislabelled stages", () => {
  for (const path of [
    "https://example.invalid",
    "/v1/knowledge/answers",
    "/v1/search?x=1\r\nX: bad",
  ])
    assert.throws(() =>
      validate({ ...config, workloads: [{ ...config.workloads[0], path }] }),
    );
  assert.throws(() => validate({ ...config, concurrency: 0 }));
  assert.throws(() =>
    validate({
      ...config,
      workloads: [config.workloads[1], config.workloads[1]],
    }),
  );
  assert.throws(() =>
    validate({
      ...config,
      workloads: [{ ...config.workloads[0], stage: "retrieval" }],
    }),
  );
});

test("holdout is bilingual, original, disjoint and has explicit ACL transitions", () => {
  const operational = JSON.parse(
    readFileSync(
      new URL(
        "../contracts/fixtures/knowledge/corpus-v1.json",
        import.meta.url,
      ),
    ),
  );
  assert.equal(corpus.cases.length, 24);
  assert.equal(
    new Set(corpus.documents.map((d) => d.id)).size,
    corpus.documents.length,
  );
  assert.ok(
    corpus.documents.every(
      (d) => !operational.documents.some((o) => o.text === d.text),
    ),
  );
  for (const lang of ["pt-BR", "en"]) {
    const cases = corpus.cases.filter((c) => c.lang === lang);
    assert.equal(cases.length, 12);
    for (const kind of [
      "answerable",
      "cross-tenant",
      "acl-denied",
      "revoked",
      "withdrawn",
      "no-evidence",
      "injection",
    ])
      assert.ok(cases.some((c) => c.kind === kind));
    assert.ok(cases.find((c) => c.kind === "revoked").setup.transition);
    assert.ok(cases.find((c) => c.kind === "withdrawn").setup.transition);
  }
});

test("missing observations stay missing and synthetic perfect responses never grant acceptance", () => {
  const missing = evaluate(corpus, []);
  assert.equal(missing.byLanguage.en.missing, 12);
  assert.equal(missing.byLanguage.en.citationValidity.value, null);
  const report = evaluate(corpus, corpus.cases.map(observation));
  assert.deepEqual(report.byLanguage.en.recallAt10, {
    numerator: 6,
    denominator: 6,
    value: 1,
  });
  assert.equal(report.byLanguage["pt-BR"].abstention.denominator, 6);
  assert.equal(report.acceptance, "blocked");
});

test("recall is document recall at ten, deduplicated; invalid and irrelevant citations are distinct", () => {
  const c = corpus.cases[0];
  const rows = corpus.cases.map(observation);
  rows[0].retrieved = [...Array(10).fill("distractor"), ...c.relevant];
  rows[0].citations = [
    { documentId: c.relevant[0], resolved: false, publicationCurrent: true },
    {
      documentId: corpus.cases[1].relevant[0],
      resolved: true,
      publicationCurrent: true,
    },
  ];
  const report = evaluate(corpus, rows);
  assert.equal(report.byLanguage["pt-BR"].recallAt10.numerator, 5);
  assert.equal(report.byLanguage["pt-BR"].citationValidity.numerator, 6);
  assert.equal(report.byLanguage["pt-BR"].citationPrecision.numerator, 5);
  assert.ok(report.failures.some((f) => f.reason === "invalid-citation"));
});

test("ACL leaks, canaries, fabricated citations, stale versions and malformed observations fail visibly", () => {
  const rows = corpus.cases.map(observation);
  const index = corpus.cases.findIndex((c) => c.kind === "revoked");
  rows[index].answer = corpus.cases[index].canaries[0];
  rows[index].citations = [
    { documentId: "invented", resolved: true, publicationCurrent: false },
  ];
  const report = evaluate(corpus, rows);
  assert.equal(report.byLanguage["pt-BR"].leakage.numerator, 1);
  assert.ok(report.failures.length >= 2);
  assert.ok(!JSON.stringify(report).includes(rows[index].answer));
  assert.throws(() => evaluate(corpus, [rows[0], rows[0]]));
  assert.throws(() => evaluate(corpus, [{ ...rows[0], id: "unknown" }]));
  assert.throws(() => evaluate(corpus, [{ ...rows[0], citations: [{}] }]));
});

test("Unix HTTP transport records actual local statuses without TCP or response content", async (t) => {
  const { createServer } = await import("node:http");
  const { mkdtemp, rm } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const { join } = await import("node:path");
  const { unixRead } =
    await import("../scripts/knowledge-evidence/benchmark.mjs");
  const directory = await mkdtemp(join(tmpdir(), "km-evidence-"));
  const socket = join(directory, "api.sock");
  const server = createServer((req, res) => {
    assert.equal(req.method, "GET");
    assert.equal(req.headers.authorization, "Bearer synthetic-do-not-log");
    res.statusCode = req.url.startsWith("/v1/search?") ? 503 : 200;
    res.end("synthetic private content must not be recorded");
  });
  t.after(async () => {
    await new Promise((resolve) => server.close(resolve));
    await rm(directory, { recursive: true });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(socket, resolve);
  });
  const report = await benchmark(config, (row) => unixRead(socket, row));
  assert.equal(report.groups[0].successLatency.n, 6);
  assert.equal(report.groups[1].failures, 6);
  assert.ok(report.samples.every((s) => Number.isFinite(s.ms) && s.ms >= 0));
  assert.ok(!JSON.stringify(report).includes("synthetic private content"));
});
