import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const [fixture, report] = process.argv.slice(2);
const { tenant, adminA, adminB, adminMemberA } = JSON.parse(
  readFileSync(fixture, "utf8"),
);
const base = process.env.KM_BASE_URL;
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

async function request(method, path, token, status, body) {
  const response = await fetch(base + path, {
    method,
    signal: AbortSignal.timeout(10000),
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.equal(response.status, status, method + " " + path);
  return response.json();
}

const providers = [
  "github",
  "gitlab",
  "bitbucket",
  "drive",
  "sharepoint",
  "onedrive",
  "confluence",
  "notion",
  "s3",
  "gcs",
  null,
];
const space = randomUUID();
const role = randomUUID();
const grant = randomUUID();
const corpus = JSON.parse(
  readFileSync(
    new URL("../contracts/fixtures/knowledge/corpus-v1.json", import.meta.url),
    "utf8",
  ),
);
const documents = [
  { text: "Licença parental de seis meses", q: "licença parental" },
  {
    text: "Overnight visitors must register at reception",
    q: "overnight visitors",
  },
  { text: "unhomologated sentinel", q: "unhomologated sentinel" },
  ...corpus.documents.map(({ query, ...row }) => ({ ...row, q: query })),
].map((document) => ({
  ...document,
  page: randomUUID(),
  publication: randomUUID(),
}));
const positive = [
  { ...documents[0], q: "licença parental de seis meses" },
  { ...documents[1], q: "register at reception" },
  ...documents.slice(0, 2),
  ...documents.slice(3),
];
const seeds = providers.map((provider) => ({ provider, source: randomUUID() }));

db(`begin;
insert into km.identity_resources(tenant_id,id,classification) values('${tenant}','${space}','internal');
insert into km.wiki_spaces(tenant_id,id,title) values('${tenant}','${space}','PKG-06 synthetic');
insert into km.identity_roles(tenant_id,id,name,actions) values('${tenant}','${role}','PKG-06 synthetic',
  array['knowledge.query','content.read','knowledge.govern','content.acl.manage']);
insert into km.identity_grants(tenant_id,id,role_id,resource_id,member_id,effect)
  values('${tenant}','${grant}','${role}','${space}','${adminMemberA}','allow');
${seeds
  .map(
    ({
      provider,
      source,
    }) => `insert into km.ingest_sources(tenant_id,id,space_id,title,provider)
  values('${tenant}','${source}','${space}','synthetic',${provider ? "'" + provider + "'" : "null"});`,
  )
  .join("\n")}
${documents
  .map(
    ({ text, page, publication }) => `
  insert into km.identity_resources(tenant_id,id,parent_id,classification) values('${tenant}','${page}','${space}','internal');
  insert into km.wiki_pages(tenant_id,id,space_id,title,content) values('${tenant}','${page}','${space}','synthetic','${text}');
  insert into km.editor_versions(tenant_id,page_id,revision,title,content,blocks) values('${tenant}','${page}',1,'synthetic','${text}','[]');
  insert into km.editor_publications(tenant_id,page_id,id,revision,published_by) values('${tenant}','${page}','${publication}',1,'${adminMemberA}');
  `,
  )
  .join("\n")}
insert into km.ingest_objects(tenant_id,source_id,remote_key,version,page_id,state)
  values('${tenant}','${seeds[0].source}','fixture','1','${documents[2].page}','draft');
insert into km.editor_outbox(tenant_id,page_id,publication_id,revision,kind) values
${documents.map(({ page, publication }) => `('${tenant}','${page}','${publication}',1,'published')`).join(",")};
commit;`);

for (const { source } of seeds) {
  const prefix = "/v1/ingestion/sources/" + source;
  await request("GET", prefix + "/objects", adminA, 404);
  await request("POST", prefix + "/credential", adminA, 404, {});
  await request("POST", prefix + "/sync", adminA, 404, {});
  await request(
    "POST",
    "/v1/ingestion/hooks/" + tenant + "/" + source,
    "",
    404,
    {},
  );
}

let indexed = false;
for (let attempt = 0; attempt < 60; attempt++) {
  indexed =
    db(
      `select count(*) from km.ingest_jobs where tenant_id='${tenant}' and page_id in (${documents.map(({ page }) => "'" + page + "'").join(",")}) and status='done'`,
    ) === String(documents.length);
  if (indexed) break;
  await new Promise((resolve) => setTimeout(resolve, 500));
}
assert.ok(indexed, "All synthetic publications processed");
assert.equal(
  db(
    `select count(*) from km.ingest_generations where tenant_id='${tenant}' and page_id='${documents[2].page}'`,
  ),
  "0",
);
await request("GET", "/v1/wiki/pages/" + documents[2].page, adminA, 404);
await request("GET", "/v1/wiki/pages/" + documents[0].page, adminA, 200);
// Simulate a stored generation created before production admission was enforced.
db(`insert into km.ingest_generations(tenant_id,page_id,publication_id,revision,profile)
 select tenant_id,'${documents[2].page}','${documents[2].publication}',1,profile
 from km.ingest_generations where tenant_id='${tenant}' and page_id='${documents[0].page}'`);
await request(
  "GET",
  "/v1/ingestion/pages/" + documents[2].page + "/chunks",
  adminA,
  404,
);

const search = (question, token = adminA) =>
  request(
    "GET",
    "/v1/search?" + new URLSearchParams({ q: question, scope: space }),
    token,
    200,
  );
const answer = (question, token = adminA) =>
  request("POST", "/v1/knowledge/answers", token, 200, {
    question,
    scope: space,
  });
const lexical = await request(
  "GET",
  "/v1/search?" +
    new URLSearchParams({ q: documents[0].q, scope: space, mode: "lexical" }),
  adminA,
  200,
);
assert.ok(lexical.results.some(({ pageId }) => pageId === documents[0].page));
await request("GET", "/v1/search?q=termo&mode=invalid", adminA, 400);
const started = performance.now();
let totalCitations = 0;
let validCitations = 0;
let retrieved = 0;
let last;
const byLanguage = {};
const retrievalMs = [];
let relevantCitations = 0;
for (const {
  page,
  q,
  text,
  lang = q.startsWith("licença") ? "pt-BR" : "en",
} of positive) {
  const track = (byLanguage[lang] ??= {
    cases: 0,
    retrieved: 0,
    relevantCitations: 0,
    citations: 0,
  });
  track.cases++;
  const queryStarted = performance.now();
  const results = (await search(q)).results;
  retrievalMs.push(performance.now() - queryStarted);
  if (results.some(({ pageId }) => pageId === page)) {
    retrieved++;
    track.retrieved++;
  }
  const response = await answer(q);
  assert.equal(response.state, "partial");
  last = response.citations.find(({ pageId }) => pageId === page);
  assert.ok(last);
  assert.equal(last.excerpt, text);
  for (const citation of response.citations) {
    totalCitations++;
    track.citations++;
    if (citation.pageId === page) {
      relevantCitations++;
      track.relevantCitations++;
    }
    assert.deepEqual(
      await request("GET", citation.href, adminA, 200),
      citation,
    );
    validCitations++;
    await request("GET", citation.href, adminB, 404);
  }
}
assert.equal(retrieved, positive.length);
const negative = await Promise.all([
  answer(documents[2].q),
  answer(documents[0].q, adminB),
  answer(documents[1].q, adminB),
  answer("qqqqvvvv zzzzzqqxx alakazamlkk"),
]);
assert.ok(
  negative.every(
    ({ state, citations }) => state === "abstained" && citations.length === 0,
  ),
);
assert.deepEqual((await search(documents[0].q, adminB)).results, []);
const relatedGrant = randomUUID();
db(`insert into km.wiki_relations(tenant_id,id,source_id,target_id,kind)
  values('${tenant}','${randomUUID()}','${documents[0].page}','${documents[1].page}','reference');`);
const linked = await answer(documents[0].q);
assert.ok(linked.citations.some(({ pageId }) => pageId === documents[1].page));
db(`insert into km.identity_grants(tenant_id,id,role_id,resource_id,member_id,effect)
  values('${tenant}','${relatedGrant}','${role}','${documents[1].page}','${adminMemberA}','deny');
  update km.organizations set policy_epoch=policy_epoch+1 where tenant_id='${tenant}';`);
const linkedDenied = await answer(documents[0].q);
assert.ok(
  linkedDenied.citations.some(({ pageId }) => pageId === documents[0].page),
);
assert.ok(
  !linkedDenied.citations.some(({ pageId }) => pageId === documents[1].page),
);
db(`delete from km.identity_grants where id='${relatedGrant}';
  delete from km.wiki_relations where tenant_id='${tenant}' and source_id='${documents[0].page}';`);

db(`delete from km.identity_grants where tenant_id='${tenant}' and id='${grant}';
    update km.organizations set policy_epoch=policy_epoch+1 where tenant_id='${tenant}';`);
await request("GET", last.href, adminA, 404);
assert.equal((await answer(documents[0].q)).state, "abstained");
const expectedAnswers = positive.length + negative.length - 2 + 3;
assert.equal(
  db(
    `select sum(requests) from km.knowledge_usage_daily where tenant_id='${tenant}' and operation='answer'`,
  ),
  String(expectedAnswers),
);
assert.equal(
  db(
    `select coalesce(sum(model_calls+cache_hits+input_tokens+output_tokens),0) from km.knowledge_usage_daily where tenant_id='${tenant}'`,
  ),
  "0",
);
const metrics = {
  fixture: corpus.version,
  evidenceMode: "no-model",
  corpusDocuments: corpus.documents.length,
  byLanguage,
  relevantCitations,
  citationPrecision: relevantCitations / totalCitations,
  retrievalLatencyMs: Object.fromEntries(
    [50, 95, 99].map((p) => [
      `p${p}`,
      Math.round(
        retrievalMs.toSorted((a, b) => a - b)[
          Math.ceil((p / 100) * retrievalMs.length) - 1
        ],
      ),
    ]),
  ),
  topology: "shared-A-B",
  positiveQuestions: positive.length,
  negativeQuestions: negative.length,
  providerGates: seeds.length,
  relatedEvidenceAuthorizesBeforeRead: true,
  recallAt10: retrieved / positive.length,
  retrieved,
  validCitations,
  totalCitations,
  citationValidity: validCitations / totalCitations,
  abstention:
    negative.filter(({ state }) => state === "abstained").length /
    negative.length,
  elapsedMs: Math.round(performance.now() - started),
  externalModelCalls: 0,
};
if (report) writeFileSync(report, JSON.stringify(metrics, null, 2) + "\n");
console.log(JSON.stringify(metrics));
