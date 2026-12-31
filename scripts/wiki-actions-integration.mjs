// The wiki through the API: what a save keeps, what can be removed and who
// sees any of it. Runs inside scripts/integration.sh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";

const [, , identityFile, browserFile, program, ...parameters] = process.argv;
const { tenant, adminA, adminB, adminMemberA } = JSON.parse(
  readFileSync(identityFile, "utf8"),
);
const browser = JSON.parse(readFileSync(browserFile, "utf8"));
const db = (text) =>
  execFileSync(program, [...parameters, "-c", text], {
    encoding: "utf8",
  }).trim();
const client =
  (token) =>
  async (method, path, body, status = 200) => {
    const response = await fetch(process.env.KM_BASE_URL + "/v1" + path, {
      method,
      headers: {
        "Content-Type": "application/json",
        connection: "close",
        Authorization: "Bearer " + token,
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(15000),
    });
    assert.equal(response.status, status, `${method} ${path}`);
    return response.json();
  };
const signIn = async (email) => {
  const session = await client("")("POST", "/sessions", {
    orgHint: tenant,
    email,
    password: browser.password,
  });
  return client(session.accessToken);
};
const owner = client(adminA);
const foreign = client(adminB);
// Reads one other space only.
const outsider = await signIn(browser.email);
const outsiderId = (await outsider("GET", "/me")).id;
const colleague = await signIn(browser.workspaceEmail);
const audited = (action, resource) =>
  Number(
    db(`select count(*) from km.identity_audit where tenant_id='${tenant}'
      and action='${action}' and resource_id='${resource}' and outcome='success'`),
  );

// What a person may do for a moment, and nothing after it.
const allowing = async (member, actions, resource, work) => {
  const role = randomUUID();
  db(`insert into km.identity_roles(tenant_id,id,name,actions)
      values('${tenant}','${role}','Ensaio ${role}',array['${actions.join("','")}']);
    insert into km.identity_grants(tenant_id,id,role_id,member_id,resource_id,effect)
      values('${tenant}',gen_random_uuid(),'${role}','${member}','${resource}','allow')`);
  await work();
  db(`delete from km.identity_grants where tenant_id='${tenant}' and role_id='${role}';
    delete from km.identity_roles where tenant_id='${tenant}' and id='${role}'`);
};

const word = "jacaranda" + randomUUID().slice(0, 6);
const space = (await owner("POST", "/wiki/spaces", { title: "Sala " + word }))
  .id;
const table = {
  id: randomUUID(),
  kind: "table",
  text: `Item|Valor\n${word}|1`,
};
const blocks = [
  { id: randomUUID(), kind: "text", text: "Abertura" },
  table,
  { id: randomUUID(), kind: "mermaid", text: "flowchart LR\nA --> B" },
  { id: randomUUID(), kind: "checklist", text: "Conferir", checked: true },
  {
    id: randomUUID(),
    kind: "link",
    text: "Manual",
    url: "https://example.invalid/manual",
  },
];
const page = (
  await owner("POST", "/wiki/pages", {
    spaceId: space,
    title: "Folha " + word,
    blocks,
  })
).id;
const at = "/wiki/pages/" + page;
const read = () => owner("GET", at);
const save = async (change) =>
  owner("PATCH", at, { revision: (await read()).revision, ...change });
const remark = async (call, text, more = {}) =>
  (await call("POST", at + "/comments", { text, ...more })).id;
const remarks = async (call = owner) => call("GET", at + "/comments");

// 1. Saving.
assert.deepEqual((await read()).blocks, blocks);
const anchored = await remark(owner, "Preso na tabela", { anchor: table.id });
await save({ title: "Folha nova " + word, tags: ["a"], edits: [] });
assert.deepEqual((await read()).blocks, blocks);
// A client that always sends the whole text does no harm either.
await save({ title: "Folha " + word, content: (await read()).content });
assert.deepEqual((await read()).blocks, blocks);
await save({
  edits: [{ blocks: [table.id], text: table.text + "\noutro|2" }],
});
assert.deepEqual((await read()).blocks, [
  blocks[0],
  { ...table, text: table.text + "\noutro|2" },
  ...blocks.slice(2),
]);
assert.equal(
  (await remarks()).find(({ id }) => id === anchored).orphaned,
  false,
);
await save({
  blocks: (await read()).blocks.map(({ id, text }) => ({ id, text })),
});
assert.equal((await read()).blocks[2].kind, "mermaid");
await owner(
  "PATCH",
  at,
  { revision: (await read()).revision, content: "a", edits: [] },
  400,
);
console.log("salvar mantém tabelas, diagramas, links e comentários presos");

// 4. Comments, files and relations.
const root = await remark(owner, "Pergunta");
const reply = await remark(colleague, "Resposta", { rootId: root });
await owner("DELETE", `${at}/comments/${reply}`, undefined, 404);
await owner("DELETE", `${at}/comments/${root}`);
let rows = await remarks();
assert.deepEqual(
  rows
    .filter(({ id }) => [root, reply].includes(id))
    .map(({ body, deleted, editable }) => [body, deleted, editable]),
  [
    ["", true, false],
    ["Resposta", false, false],
  ],
);
await owner("PATCH", `${at}/comments/${root}`, { resolved: true }, 404);
await colleague("POST", at + "/comments", { text: "a", rootId: root }, 404);
await colleague("DELETE", `${at}/comments/${reply}`);
await owner("DELETE", `${at}/comments/${anchored}`);
assert.deepEqual(await remarks(), []);
assert.equal(audited("wiki.comment.delete", page), 3);

const upload = await owner("POST", at + "/attachments", {
  filename: "nota.txt",
  contentType: "text/plain",
  data: Buffer.from("Nota").toString("base64"),
});
const second = (
  await owner("POST", "/wiki/pages", { spaceId: space, title: "Vizinha" })
).id;
const link = async () =>
  (
    await owner("POST", at + "/relations", {
      targetId: second,
      type: "reference",
    })
  ).id;
const relation = await link();
for (const path of [
  `/attachments/${upload.id}`,
  `/relations/${relation}`,
  "",
]) {
  await outsider("DELETE", at + path, undefined, 404);
  await foreign("DELETE", at + path, undefined, 404);
}
await owner("DELETE", `${at}/attachments/${upload.id}`);
assert.deepEqual(await owner("GET", at + "/attachments"), []);
assert.equal(audited("wiki.attachment.delete", page), 1);
await owner("DELETE", `${at}/relations/${relation}`);
// Also from the page it points to, by who may edit both.
const incoming = `/wiki/pages/${second}/relations/${await link()}`;
await allowing(
  outsiderId,
  ["content.read", "content.edit"],
  second,
  async () => {
    await outsider("GET", "/wiki/pages/" + second);
    await outsider("DELETE", incoming, undefined, 404);
  },
);
assert.equal((await owner("GET", at + "/relations")).length, 1);
await owner("DELETE", incoming);
assert.deepEqual(await owner("GET", at + "/relations"), []);
assert.equal(audited("wiki.relation.delete", page), 2);
console.log(
  "comentário, anexo e relação: excluídos, com permissão e auditoria",
);

// 4. Renaming the space.
const place = "/wiki/spaces/" + space;
for (const call of [outsider, foreign])
  await call("PATCH", place, { title: "Tomado" }, 404);
await allowing(outsiderId, ["content.read"], space, async () => {
  await outsider("GET", at);
  await outsider("PATCH", place, { title: "Tomado" }, 404);
});
await owner("PATCH", place, { title: " " }, 400);
await owner("PATCH", place, { title: "Quarto " + word });
assert.equal(audited("wiki.space.rename", space), 1);
assert.equal(
  (await owner("GET", "/wiki/spaces")).find(({ id }) => id === space).title,
  "Quarto " + word,
);

// 3. The trash, seen by who can and cannot reach it.
const hidden = async (call) => {
  assert.ok(!JSON.stringify(await call("GET", "/wiki/trash")).includes(word));
  assert.ok(!JSON.stringify(await call("GET", "/wiki/spaces")).includes(word));
  assert.deepEqual(await call("GET", "/wiki/pages?q=" + word), []);
  for (const path of ["", "/comments", "/attachments", "/relations"])
    await call("GET", at + path, undefined, 404);
  for (const path of ["versions", "reviews", "reviewers"])
    await call("GET", `/editor/pages/${page}/${path}`, undefined, 404);
};
await hidden(outsider);
await hidden(foreign);
await owner("DELETE", at);
const trashed = async (call, id) =>
  (await call("GET", "/wiki/trash")).find((item) => item.id === id);
assert.equal((await trashed(owner, page)).title, "Folha " + word);
await hidden(outsider);
await hidden(foreign);
// Who only manages the access does not learn the name.
await allowing(outsiderId, ["content.acl.manage"], space, async () => {
  assert.equal((await trashed(outsider, page)).title, null);
});
await owner("POST", `/wiki/trash/${page}/restore`, { kind: "page" });

for (const call of [outsider, foreign])
  await call("DELETE", place, undefined, 404);
await owner("DELETE", place);
assert.deepEqual(await owner("GET", "/wiki/pages?q=" + word), []);
await owner("GET", at, undefined, 404);
assert.equal((await trashed(owner, space)).title, "Quarto " + word);
await hidden(outsider);
await hidden(foreign);
await owner("POST", `/wiki/trash/${space}/restore`, { kind: "space" });
assert.equal((await read()).blocks[1].kind, "table");
assert.equal(audited("wiki.space.trash", space), 1);
assert.equal(audited("wiki.space.restore", space), 1);
console.log(
  "espaço renomeado, na lixeira pelo nome e de volta; nada aparece sem acesso nem na outra empresa",
);

// 5. The policy, with a record of who changed it.
const policy = `/editor/spaces/${space}/policy`;
await owner("PATCH", policy, { approvalRequired: true, retentionDays: 90 });
assert.deepEqual(await owner("GET", policy), {
  approval_required: true,
  retention_days: 90,
});
assert.equal(audited("editor.policy-updated", space), 1);
await outsider("GET", policy, undefined, 404);
await foreign("GET", policy, undefined, 404);

// 7. Names, and only who may approve.
const reviewers = `/editor/pages/${page}/reviewers`;
const mine = db(
  `select name from km.memberships where tenant_id='${tenant}' and id='${adminMemberA}'`,
);
assert.equal(
  (await owner("GET", `/editor/pages/${page}/versions`))[0].actor_name,
  mine,
);
assert.ok(!(await owner("GET", reviewers)).some(({ id }) => id === outsiderId));
const approver = randomUUID();
db(`insert into km.identity_roles(tenant_id,id,name,actions)
    values('${tenant}','${approver}','Ensaio de aprovação',array['content.read','content.approve']);
  insert into km.identity_grants(tenant_id,id,role_id,member_id,resource_id,effect)
    values('${tenant}',gen_random_uuid(),'${approver}','${outsiderId}','${space}','allow')`);
const people = await owner("GET", reviewers);
assert.ok(people.some(({ id }) => id === outsiderId));
assert.ok(!people.some(({ id }) => id === adminMemberA));
for (const person of people)
  assert.deepEqual(Object.keys(person).sort(), ["id", "name"]);
// Reads the page but may not ask for a review.
await outsider("GET", reviewers, undefined, 404);
await owner("POST", `/editor/pages/${page}/reviews`, {
  reviewerId: outsiderId,
  expectedRevision: (await read()).revision,
});
const review = async (call) =>
  (await call("GET", `/editor/pages/${page}/reviews`))[0];
assert.equal((await review(owner)).mine, false);
assert.equal((await review(outsider)).mine, true);
assert.equal(
  (await review(owner)).reviewer_name,
  people.find(({ id }) => id === outsiderId).name,
);
console.log("política com registro, nomes e lista só de quem pode aprovar");

// The page goes, and the space stays for the test on the screen.
await owner("DELETE", at);
await owner("DELETE", "/wiki/pages/" + second);
await owner("PATCH", policy, { approvalRequired: true, retentionDays: 90 });
await owner("PATCH", place, { title: "Espaço dos reparos" });
writeFileSync(browserFile, JSON.stringify({ ...browser, repairs: space }), {
  mode: 0o600,
});
