// Proves that a question without an answer only leaves the conversation when
// its owner sends it, reaches who may answer it and enters the base after an
// approval. Receives {base,a:{token},b:{token}} as JSON, like
// history-integration.mjs. The session of A must have confirmed the code.
// node scripts/gaps-integration.mjs STATE COMMAND...
// COMMAND runs SQL from its input, to age a draft and apply the retention.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes, randomInt, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";

const { base, a, b } = JSON.parse(readFileSync(process.argv[2], "utf8"));
const [command, ...parameters] = process.argv.slice(3);
assert.ok(command, "Inform the command that runs SQL");

async function call(who, method, path, { body, key, status = 200 } = {}) {
  const response = await fetch(base + "/v1" + path, {
    method,
    headers: {
      ...(who ? { Authorization: "Bearer " + who.token } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(key ? { "Idempotency-Key": key } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(45000),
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

async function person(name, actions) {
  const role = await call(a, "POST", "/roles", {
    body: { name: `${name} ${word}`, actions },
  });
  const email = `${name.toLowerCase()}-${word}@example.invalid`;
  const password = randomBytes(18).toString("hex");
  const { proof } = await call(a, "POST", "/members", {
    body: { email, name, roleId: role.id },
  });
  await call(null, "POST", "/invitations/accept", {
    body: { proof, password },
  });
  const session = await call(null, "POST", "/sessions", {
    body: { orgHint: proof.split(".")[0], email, password },
  });
  const who = { token: session.accessToken };
  return { ...who, id: (await call(who, "GET", "/me")).id, name };
}
const reads = ["content.read", "knowledge.query"];
const asker = await person("Pergunta", reads);
const second = await person("Segunda", reads);
const writer = await person("Escreve", [...reads, "content.edit"]);
const approver = await person("Aprova", [
  ...reads,
  "content.approve",
  "content.publish",
]);

const { id: space } = await call(a, "POST", "/wiki/spaces", {
  body: { title: "Lacunas " + word },
});
async function refused(who, message) {
  const { id } = await call(who, "POST", "/conversations", {
    body: { title: "Conversa " + word },
  });
  const { turnId } = await call(who, "POST", `/conversations/${id}/turns`, {
    body: { message, scope: space, mode: "lexical" },
    key: randomUUID(),
    status: 202,
  });
  const turn = await eventually(async () => {
    const { turns } = await call(who, "GET", "/conversations/" + id);
    return turns[0].state === "completed" && turns[0];
  }, "The turn did not finish");
  assert.equal(turn.answer.state, "abstained");
  return { conversation: id, turn: turnId };
}
const send = (who, turnId, question, options = {}) =>
  call(who, "POST", "/gaps", {
    body: { turnId, spaceId: options.space ?? space, question },
    ...options,
  });
const queue = async (who) =>
  (await call(who, "GET", "/gaps")).queue.filter(
    ({ spaceId }) => spaceId === space,
  );
const notices = async (who, about) =>
  (await call(who, "GET", "/notifications")).filter(
    (notice) => notice.about === about,
  ).length;

const secret = `Assunto reservado ${word}`;
const asked = await refused(asker, `${secret}: qual é o valor do auxílio?`);
for (const who of [a, writer, approver, second])
  assert.equal((await queue(who)).length, 0);
console.log("pergunta sem resposta não sai da conversa sozinha");

const destination = await call(
  asker,
  "GET",
  "/gaps/destination?turn=" + asked.turn,
);
assert.equal(destination.spaceId, space);
for (const who of [a, b, writer]) {
  await call(who, "GET", "/gaps/destination?turn=" + asked.turn, {
    status: 404,
  });
  await send(who, asked.turn, "Qual é o valor?", { status: 404 });
}
await send(asker, asked.turn, "Qual é o valor?", {
  space: randomUUID(),
  status: 404,
});
const question = `Qual é o valor do auxílio ${word}?`;
assert.equal((await send(asker, asked.turn, question)).state, "open");
assert.equal((await send(asker, asked.turn, "Outra vez")).state, "open");
const {
  turns: [sent],
} = await call(asker, "GET", "/conversations/" + asked.conversation);
assert.equal(sent.sent, "open");

const again = await refused(second, "Quanto é o auxílio?");
await send(second, again.turn, `  qual e o valor do AUXÍLIO ${word}`);
let [gap, ...rest] = await queue(writer);
assert.equal(rest.length, 0);
assert.equal(gap.question, question);
assert.equal(gap.people, 2);
assert.equal(gap.questions.length, 2);
const seen = JSON.stringify(await call(writer, "GET", "/gaps"));
for (const hidden of [secret, asker.id, second.id, asked.turn, "Pergunta "])
  assert.ok(!seen.includes(hidden), "The queue shows " + hidden);
const records = (await call(a, "GET", "/audit-events")).filter(
  (record) =>
    record.action === "knowledge.gap.sent" && record.resource_id === space,
);
assert.equal(records.length, 2);
for (const record of records) assert.equal(record.actor_id, null);
console.log("perguntas iguais ficam juntas, sem conversa nem autoria");

// Who may only read, or belongs elsewhere, sees and changes nothing.
for (const who of [asker, second, approver])
  assert.equal((await queue(who)).length, 0);
assert.ok(
  !JSON.stringify(await call(b, "GET", "/gaps")).includes(word),
  "Another organization sees the question",
);
const answer = {
  title: question,
  content: `O auxílio ${word} é de R$ 321 por mês.`,
};
for (const who of [b, asker, approver]) {
  await call(who, "GET", `/gaps/${gap.id}/people`, { status: 404 });
  await call(who, "PATCH", "/gaps/" + gap.id, {
    body: { assigneeId: approver.id },
    status: 404,
  });
  await call(who, "POST", `/gaps/${gap.id}/answer`, {
    body: answer,
    status: 404,
  });
  await call(who, "POST", `/gaps/${gap.id}/dismissal`, {
    body: { note: "não" },
    status: 404,
  });
}
await call(writer, "DELETE", "/gaps/questions/" + gap.questions[0].id, {
  status: 404,
});
const { people } = await call(writer, "GET", `/gaps/${gap.id}/people`);
assert.ok(people.some(({ id }) => id === writer.id));
assert.ok(!people.some(({ id }) => [asker.id, approver.id].includes(id)));
await call(writer, "PATCH", "/gaps/" + gap.id, {
  body: { assigneeId: approver.id },
  status: 404,
});
await call(a, "PATCH", "/gaps/" + gap.id, { body: { assigneeId: writer.id } });
assert.ok((await queue(writer))[0].assignedToMe);
console.log("só quem pode editar o espaço responde e encaminha");

const { id: apart } = await call(writer, "POST", `/gaps/${gap.id}/split`, {
  body: { questionId: gap.questions[1].id },
});
assert.equal((await queue(writer)).length, 2);
await call(b, "POST", `/gaps/${apart}/merge`, {
  body: { into: gap.id },
  status: 404,
});
await call(writer, "POST", `/gaps/${apart}/merge`, { body: { into: gap.id } });
[gap, ...rest] = await queue(writer);
assert.deepEqual([rest.length, gap.people], [0, 2]);
console.log("dá para separar e juntar perguntas");

// This space only publishes what somebody else approved.
await call(a, "PATCH", `/editor/spaces/${space}/policy`, {
  body: { approvalRequired: true, retentionDays: 365 },
});
const draft = await call(writer, "POST", `/gaps/${gap.id}/answer`, {
  body: answer,
});
await call(writer, "POST", `/gaps/${gap.id}/answer`, {
  body: answer,
  status: 409,
});
const found = async (who) =>
  JSON.stringify(
    await call(
      who,
      "GET",
      "/search?" + new URLSearchParams({ q: "auxílio " + word, scope: space }),
    ),
  ).includes("321");
await pause(1500);
assert.equal(await found(asker), false);
// Who asked is not told about the steps before the answer.
assert.equal((await call(asker, "GET", "/gaps")).sent[0].state, "open");
assert.ok(!(await call(asker, "GET", "/gaps")).sent[0].pageId);
assert.equal(await notices(approver, "gap-approval"), 1);
const decide = (who, revision, body, status = 200) =>
  call(who, "POST", `/gaps/${gap.id}/decision`, {
    body: { revision, ...body },
    status,
  });
await decide(writer, draft.revision, { approved: true }, 404);
await decide(b, draft.revision, { approved: true }, 404);
await decide(asker, draft.revision, { approved: true }, 404);
await decide(writer, draft.revision, { approved: false, note: "x" }, 404);
await decide(approver, draft.revision + 1, { approved: true }, 409);
await decide(approver, draft.revision, { approved: false }, 400);
await decide(approver, draft.revision, {
  approved: false,
  note: "Diga desde quando vale.",
});
assert.equal((await queue(writer))[0].note, "Diga desde quando vale.");
assert.equal(await notices(writer, "gap-returned"), 1);
await decide(approver, draft.revision, { approved: true }, 409);
const revised = await call(writer, "POST", `/gaps/${gap.id}/answer`, {
  body: {
    ...answer,
    content: answer.content + " Vale desde janeiro.",
    revision: draft.revision,
  },
});
// Whoever changes the text can no longer approve it, administrator or not.
const adjusted = await call(a, "POST", `/gaps/${gap.id}/answer`, {
  body: {
    ...answer,
    content: answer.content + " Vale desde fevereiro.",
    revision: revised.revision,
  },
});
await decide(a, adjusted.revision, { approved: true }, 403);
assert.ok((await queue(a))[0].needsAnother);
// Retention erases the old text, not the memory of who wrote it. Here
// the owner of the tables is limited to the organization of the check.
const { tenant } = await call(a, "GET", "/me");
const left = execFileSync(command, parameters, {
  encoding: "utf8",
  input: `SET ROLE km_migrate; SET km.tenant_id='${tenant}';
    UPDATE km.editor_versions SET saved_at=now()-interval '20 years' WHERE page_id='${draft.pageId}';
    ${readFileSync("infra/editor-maintenance.sql", "utf8")}
    SELECT string_agg(revision::text,',') FROM km.editor_versions WHERE page_id='${draft.pageId}';`,
}).trim();
assert.equal(left.split("\n").at(-1), String(adjusted.revision));
const { id: also } = await call(a, "POST", "/roles", {
  body: {
    name: "Também aprova " + word,
    actions: ["content.approve", "content.publish"],
  },
});
await call(a, "POST", "/grants", {
  body: {
    roleId: also,
    memberId: writer.id,
    resourceId: space,
    effect: "allow",
  },
});
await decide(writer, adjusted.revision, { approved: true }, 403);
console.log("rascunho não responde e pede a aprovação de outra pessoa");

await decide(approver, adjusted.revision, { approved: true });
await eventually(() => found(asker), "The answer did not enter the base");
const {
  sent: [closed],
} = await call(asker, "GET", "/gaps");
assert.deepEqual([closed.state, closed.pageId], ["answered", draft.pageId]);
for (const who of [asker, second])
  assert.equal(await notices(who, "gap-answered"), 1);
assert.equal((await queue(writer)).length, 0);
await decide(approver, adjusted.revision, { approved: true }, 409);
console.log("resposta aprovada entra na base e quem perguntou é avisado");

// A question accepted while the group is taken apart is never lost.
for (let round = 0; round < 4; round++) {
  const same = `Dúvida ${round} ao mesmo tempo ${word}?`;
  const [one, two] = [await refused(asker, same), await refused(second, same)];
  await send(asker, one.turn, same);
  const [mine] = (await call(asker, "GET", "/gaps")).sent;
  await Promise.all([
    send(second, two.turn, same),
    call(asker, "DELETE", "/gaps/questions/" + mine.id),
  ]);
  const kept = (await call(second, "GET", "/gaps")).sent[0];
  assert.deepEqual([kept.question, kept.state], [same, "open"]);
  const [waiting] = (await queue(writer)).filter(
    (row) => row.question === same,
  );
  assert.equal(waiting.people, 1);
  await call(writer, "POST", `/gaps/${waiting.id}/dismissal`, {
    body: { note: "Fim da rodada" },
  });
}
console.log("envio e retirada ao mesmo tempo não perdem pergunta");

// Losing the space also hides the answer and the reason of a refusal.
const other = await refused(asker, "Outra dúvida");
await send(asker, other.turn, `Dúvida encerrada ${word}?`);
const [closing] = await queue(writer);
await call(writer, "POST", `/gaps/${closing.id}/dismissal`, {
  body: { note: "Motivo " + word },
});
assert.equal(
  (await call(asker, "GET", "/gaps")).sent[0].note,
  "Motivo " + word,
);
const third = await refused(asker, "Mais uma dúvida");
const { id: role } = await call(a, "POST", "/roles", {
  body: { name: "Sem acesso " + word, actions: reads },
});
await call(a, "POST", "/grants", {
  body: {
    roleId: role,
    memberId: asker.id,
    resourceId: space,
    effect: "deny",
  },
});
const lost = (await call(asker, "GET", "/gaps")).sent;
assert.ok(!JSON.stringify(lost).includes("Motivo " + word));
assert.ok(lost.every((item) => !item.pageId));
assert.equal(await notices(asker, "gap-answered"), 0);
await send(asker, third.turn, "Ainda posso?", { status: 404 });
console.log("sem acesso ao espaço, some a resposta e não dá para enviar");

for (const { id } of lost) await call(asker, "DELETE", "/gaps/questions/" + id);
assert.equal((await call(asker, "GET", "/gaps")).sent.length, 0);

// The answer of an erased document stops counting and the question returns.
await call(a, "DELETE", "/wiki/pages/" + draft.pageId);
assert.equal((await queue(writer))[0].state, "open");
console.log("documento apagado devolve a pergunta para a fila");

// These people exist only for this check.
for (const { id } of [asker, second, writer, approver])
  await call(a, "PATCH", "/members/" + id, { body: { state: "suspended" } });
