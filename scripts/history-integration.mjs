// Proves that history only shows what replaced versions said, to whoever may
// read the document now. Receives {base,a:{token,member},b:{token}} as JSON.
// The session of A must have confirmed the second factor.
import assert from "node:assert/strict";
import { randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";

const { base, a, b } = JSON.parse(readFileSync(process.argv[2], "utf8"));

async function call(who, method, path, { body, file, status = 200 } = {}) {
  const response = await fetch(base + "/v1" + path, {
    method,
    headers: {
      Authorization: "Bearer " + who.token,
      ...(file
        ? { "Content-Type": "application/octet-stream" }
        : body
          ? { "Content-Type": "application/json" }
          : {}),
    },
    ...(file ? { body: file } : body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30000),
  });
  const result = await response.json();
  assert.equal(
    response.status,
    status,
    `${method} ${path} ${JSON.stringify(result)}`,
  );
  return result;
}

async function eventually(work, message) {
  for (let i = 0; i < 120; i++) {
    const result = await work();
    if (result) return result;
    await pause(500);
  }
  assert.fail(message);
}

const word = Array.from({ length: 10 }, () =>
  String.fromCharCode(97 + randomInt(26)),
).join("");
const { id: space } = await call(a, "POST", "/wiki/spaces", {
  body: { title: "Histórico " + word },
});
const page = (id) => call(a, "GET", "/wiki/pages/" + id);
const write = async (id, content) =>
  call(a, "PATCH", "/wiki/pages/" + id, {
    body: {
      title: (await page(id)).title,
      content,
      revision: (await page(id)).revision,
    },
  });
const publish = async (id) =>
  call(a, "POST", `/editor/pages/${id}/publication`, {
    body: { expectedRevision: (await page(id)).revision },
  });
const create = async (title, content) => {
  const { id } = await call(a, "POST", "/wiki/pages", {
    body: { spaceId: space, title: title + " " + word, content },
  });
  await publish(id);
  return id;
};
const document = (id, options = {}) =>
  call(options.who ?? a, "GET", "/knowledge/documents/" + id, options);
const compare = (id, from, options = {}) =>
  call(
    options.who ?? a,
    "GET",
    `/knowledge/documents/${id}/changes?from=${from}`,
    options,
  );
const compared = (id, from) =>
  eventually(async () => {
    const result = await compare(id, from);
    return result.readable && result;
  }, "The version text was not recorded");
const search = async (text) =>
  (
    await call(
      a,
      "GET",
      "/search?" + new URLSearchParams({ q: text + " " + word, scope: space }),
    )
  ).results;
const answer = (question) =>
  call(a, "POST", "/knowledge/answers", {
    body: { question: question + " " + word, scope: space, mode: "lexical" },
  });

const policy = await create("Política", `O prazo ${word} é de 10 dias.`);
const [first] = (await document(policy)).versions;
await compare(policy, first.id, { status: 404 });
// Text that was saved but not published never enters the history.
await write(policy, `Rascunho reservado ${word}.`);
await write(policy, `O prazo ${word} é de 15 dias.`);
await publish(policy);
let state = await document(policy);
assert.equal(state.status.state, "current");
assert.equal(state.versions.length, 2);
assert.equal(state.versions[1].id, first.id);
assert.equal(state.versions[1].until, state.versions[0].publishedAt);
let changes = await compared(policy, first.id);
assert.deepEqual(changes.changes, [
  {
    section: [],
    before: `O prazo ${word} é de 10 dias.`,
    after: `O prazo ${word} é de 15 dias.`,
  },
]);
assert.ok(!JSON.stringify([state, changes]).includes("reservado"));
await call(
  a,
  "GET",
  `/knowledge/documents/${policy}/changes?from=${state.versions[0].id}&to=${first.id}`,
  { status: 404 },
);
await compare(policy, randomUUID(), { status: 404 });
console.log("histórico mostra só versões publicadas, em ordem");

for (const path of [
  "/knowledge/documents/" + policy,
  `/knowledge/documents/${policy}/changes?from=${first.id}`,
])
  await call(b, "GET", path, { status: 404 });
assert.ok(
  !JSON.stringify(
    await call(b, "GET", "/knowledge/documents?q=" + word),
  ).includes(word),
);

// What somebody withdrew does not come back through the history.
await call(a, "DELETE", `/editor/pages/${policy}/publication`, {
  body: { expectedRevision: (await page(policy)).revision },
});
await document(policy, { status: 404 });
await compare(policy, first.id, { status: 404 });
await write(policy, `O prazo ${word} é de 20 dias.`);
await publish(policy);
state = await document(policy);
assert.equal(state.versions.length, 1);
await compare(policy, first.id, { status: 404 });
console.log("versão retirada não volta pelo histórico");

const manual = await create("Manual", `O prazo ${word} é de 30 dias.`);
const mark = (id, otherId, kind, options = {}) =>
  call(options.who ?? a, "POST", `/knowledge/documents/${id}/marks`, {
    body: { state: kind, otherId },
    ...options,
  });
await mark(policy, manual, "conflict", { who: b, status: 404 });
await mark(policy, policy, "conflict", { status: 400 });
await mark(policy, randomUUID(), "conflict", { status: 404 });
assert.equal(
  (await mark(policy, manual, "conflict")).status.with[0].id,
  manual,
);
assert.equal((await document(manual)).status.with[0].id, policy);
await eventually(
  async () => (await search("prazo")).length === 2,
  "Documents were not indexed",
);
assert.ok(
  (await search("prazo")).every(({ status }) => status.state === "conflict"),
);

// Only who may publish the document decides, and nobody learns the name of a
// document that is out of reach.
const roles = {};
for (const [name, actions] of Object.entries({
  read: ["content.read", "knowledge.query"],
  publish: ["content.publish"],
}))
  roles[name] = (
    await call(a, "POST", "/roles", {
      body: { name: `Ensaio ${name} ${word}`, actions },
    })
  ).id;
const deny = (roleId, resourceId) =>
  call(a, "POST", "/grants", {
    body: { roleId, memberId: a.member, resourceId, effect: "deny" },
  });
const allow = ({ id }) => call(a, "DELETE", "/grants/" + id);
let rule = await deny(roles.publish, manual);
assert.equal((await document(manual)).mayMark, false);
await mark(manual, policy, "replaced", { status: 403 });
// A conflict changes both documents, so both permissions are needed.
const [{ mark: dispute, maySettle }] = (await document(policy)).status.with;
assert.equal(maySettle, false);
const settle = (id, options) =>
  call(a, "DELETE", `/knowledge/documents/${id}/marks/${dispute}`, options);
await settle(policy, { status: 403 });
await settle(manual, { status: 403 });
await mark(policy, manual, "conflict", { status: 403 });
await allow(rule);
rule = await deny(roles.read, manual);
assert.deepEqual((await document(policy)).status, { state: "current" });
await settle(policy, { status: 404 });
await document(manual, { status: 404 });
await mark(policy, manual, "replaced", { status: 404 });
assert.ok(
  !JSON.stringify(
    await call(a, "GET", "/knowledge/documents?q=" + word),
  ).includes(manual),
);
await allow(rule);
console.log("situação segue a permissão de cada documento");

const replaced = await mark(manual, policy, "replaced");
assert.equal(replaced.status.state, "replaced");
assert.equal(replaced.status.by.id, policy);
assert.deepEqual((await document(policy)).status, { state: "current" });
assert.equal(
  (await mark(policy, manual, "replaced", { status: 409 })).code,
  "already_replaced",
);
const cited = async (question) => {
  const { citations } = await answer(question);
  return new Set(citations.map(({ pageId }) => pageId));
};
let used = await cited("prazo");
assert.ok(used.has(policy) && !used.has(manual));
// The search still finds it, with its situation.
assert.equal(
  (await search("prazo")).find(({ pageId }) => pageId === manual).status.state,
  "replaced",
);
rule = await deny(roles.read, policy);
assert.equal("by" in (await document(manual)).status, false);
await allow(rule);
await call(b, "DELETE", `/knowledge/documents/${manual}/replacement`, {
  status: 404,
});
await call(a, "DELETE", `/knowledge/documents/${manual}/replacement`);
// The dispute returns with the document, until somebody settles it.
assert.equal((await document(policy)).status.state, "conflict");
assert.deepEqual((await settle(policy)).status, { state: "current" });
assert.deepEqual((await document(manual)).status, { state: "current" });
await settle(policy, { status: 404 });
used = await cited("prazo");
assert.ok(used.has(manual));
console.log("documento substituído sai das respostas e pode voltar");

const send = (text) =>
  call(a, "POST", `/sources/files?space=${space}&name=regra.txt`, {
    file: Buffer.from(text),
  });
const { source } = await send(`A taxa ${word} é de 2%.`);
const ready = (text) =>
  eventually(async () => {
    const { documents } = await call(a, "GET", `/sources/${source}/documents`);
    return (
      documents[0]?.state === "ready" &&
      (await search("taxa")).some(({ excerpt }) => excerpt.includes(text)) &&
      documents[0].id
    );
  }, "The file was not read");
const file = await ready("2%");
await send(`A taxa ${word} é de 3%.`);
await ready("3%");
state = await document(file);
assert.equal(state.versions.length, 2);
changes = await compared(file, state.versions[1].id);
assert.deepEqual(
  changes.changes.map(({ before, after }) => [before, after]),
  [[`A taxa ${word} é de 2%.`, `A taxa ${word} é de 3%.`]],
);
await call(a, "DELETE", `/sources/${source}/documents?key=regra.txt`);
await document(file, { status: 404 });
console.log("arquivo substituído mostra as duas versões até ser apagado");
