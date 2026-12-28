import assert from "node:assert/strict";
import { test } from "node:test";
import {
  asksForChanges,
  compare,
  hasTopic,
  period,
} from "../apps/api/dist/knowledge/changes.js";
import { rivals } from "../apps/api/dist/knowledge/model.js";
import { authorizedPipeline } from "../apps/api/dist/knowledge/pipeline.js";
import { parts } from "../apps/worker/dist/ingestion/versions.js";
import { visibleAnswer } from "../apps/api/dist/conversation/protocol.js";

const part = (content, section = [], attachment_id = null) => ({
  section,
  content,
  attachment_id,
});
const sides = (changes) => changes.map(({ before, after }) => [before, after]);

test("each changed line is shown next to the line it came from", () => {
  const before = part(
    "O pedido sai em até 10 dias.\nAnexe a nota fiscal.\nO crédito sai na folha.",
  );
  const after = part(
    "O pedido sai em até 15 dias.\nAnexe a nota fiscal ou o recibo.\nO crédito sai na folha.\nValores altos exigem aprovação.",
  );
  assert.deepEqual(sides(compare([before], [after])), [
    ["O pedido sai em até 10 dias.", "O pedido sai em até 15 dias."],
    ["Anexe a nota fiscal.", "Anexe a nota fiscal ou o recibo."],
    [null, "Valores altos exigem aprovação."],
  ]);
  assert.deepEqual(sides(compare([after], [before])).at(-1), [
    "Valores altos exigem aprovação.",
    null,
  ]);
});

test("equal text, spacing and a moved line are not changes", () => {
  assert.deepEqual(compare([part("Um. Dois.")], [part("Um.\n  Dois.")]), []);
  assert.deepEqual(
    compare(
      [part("Alfa vale.\nBeta vale.\nGama vale.")],
      [part("Gama vale.\nAlfa vale.\nBeta vale.")],
    ),
    [],
  );
  assert.deepEqual(
    sides(
      compare([part("Vale.\nVale.\nFim aqui.")], [part("Vale.\nFim aqui.")]),
    ),
    [["Vale.", null]],
  );
});

test("a change keeps the section and the file of the newer text", () => {
  const [change] = compare(
    [part("Taxa de 2%.", ["Página 1"], "antigo")],
    [part("Taxa de 3%.", ["Página 2"], "novo")],
  );
  assert.deepEqual(change.section, ["Página 2"]);
  assert.deepEqual(change.files, { before: ["antigo"], after: ["novo"] });
});

test("a change records every file it quotes", () => {
  const [change] = compare(
    [part("Texto da página.")],
    [
      part("Texto da página."),
      part("Tabela alfa.", [], "b"),
      part("Contrato beta.", [], "c"),
    ],
  );
  assert.deepEqual(change.files, { before: [], after: ["b", "c"] });
});

test("a long rewrite is compared in bounded time and text", () => {
  const text = (word) =>
    part(Array.from({ length: 6000 }, (_, i) => `${word} ${i}.`).join("\n"));
  const started = Date.now();
  const changes = compare([text("antes")], [text("depois")]);
  assert.ok(Date.now() - started < 5000);
  assert.ok(changes.length >= 1);
  assert.ok(changes.every(({ after }) => (after ?? "").length <= 601));
});

for (const question of [
  "O que mudou no prazo de reembolso e quando?",
  "Quando a taxa foi alterada?",
  "Quais foram as últimas mudanças na política?",
  "Houve alguma alteração no contrato?",
  "What changed in the refund policy?",
])
  test("a question about changes is recognized: " + question, () =>
    assert.equal(asksForChanges(question), true),
  );
for (const question of [
  "Como funciona o processo de gestão de mudanças?",
  "Qual empresa faz a mudança dos móveis?",
  "Quem pode alterar o contrato?",
  "Qual é o prazo de reembolso?",
])
  test("another question keeps the usual path: " + question, () =>
    assert.equal(asksForChanges(question), false),
  );

test("a question without subject lists recent changes of its period", () => {
  assert.equal(hasTopic("O que mudou esta semana?"), false);
  assert.equal(period("O que mudou esta semana?"), 7);
  assert.equal(period("O que mudou hoje?"), 1);
  assert.equal(hasTopic("O que mudou no reembolso?"), true);
  assert.equal(period("O que mudou?"), null);
});

const excerpt = (page, similarity, content = page + " vale 10.") => ({
  id: "chunk-" + page,
  page_id: page,
  publication_id: "publication-" + page,
  revision: 1,
  block_id: "block-" + page,
  ordinal: 0,
  digest: "digest-" + page,
  content,
  heading: [page],
  attachment_id: null,
  start_offset: 0,
  end_offset: content.length,
  published_at: "2026-12-28",
  lexical_rank: 1,
  vector_rank: 1,
  similarity,
});

test("only documents about as close as the cited one are read for a conflict", () => {
  const evidence = [
    excerpt("a", 0.7),
    excerpt("b", 0.65),
    excerpt("c", 0.4),
    excerpt("d", 0.6),
    excerpt("e", 0.69),
  ];
  assert.deepEqual(rivals(evidence, new Set(["a"])), [[1], [3]]);
});

test("a conflict needs two documents and marks only its own statements", async () => {
  const evidence = [excerpt("a", 0.7), excerpt("b", 0.7), excerpt("c", 0.7)];
  const answer = (statements) =>
    authorizedPipeline("Quanto vale?", {
      authorizedPages: async () => ["a", "b", "c"],
      retrieve: async () => evidence,
      revalidate: async () => true,
      generate: async () => ({
        disposition: "contradiction",
        indices: statements.map(({ index }) => index),
        statements,
      }),
    });
  const statements = [
    { index: 0, quote: "a vale 10", text: "Vale 10.", conflict: true },
    { index: 1, quote: "b vale 10", text: "O valor é 10.", conflict: true },
    { index: 2, quote: "c vale 10", text: "São 10." },
  ];
  const both = await answer(statements);
  assert.equal(both.state, "contradiction");
  assert.deepEqual(
    both.answer.map(({ conflict }) => !!conflict),
    [true, true, false],
  );
  assert.equal(both.citations.length, 3);
  const alone = await answer([statements[0], statements[2]]);
  assert.equal(alone.state, "answered");
  assert.ok(alone.answer.every((line) => !("conflict" in line)));
});

test("earlier versions read by an answer about history stay on the server", () => {
  const visible = visibleAnswer({
    state: "history",
    answer: [{ text: "Mudou.", citation: 1, at: "2026-12-28T10:00:00Z" }],
    citations: [],
    sources: [{ pageId: "p", publicationId: "q", id: "r", past: true }],
  });
  assert.equal("sources" in visible, false);
  assert.equal(visible.answer[0].at, "2026-12-28T10:00:00Z");
});

test("a damaged character does not prevent a version from being stored", () => {
  const [kept] = parts(
    [{ id: "a", text: "Prazo\ud83d de 10\0 dias." }],
    new Set(["a"]),
  );
  assert.equal(kept.content, "Prazo\ufffd de 10 dias.");
  assert.equal(kept.attachment_id, "a");
});

test("each page of a file keeps its own label", () => {
  assert.deepEqual(
    parts(
      [
        {
          id: "a",
          text: "UmDois",
          marks: [
            { at: 0, label: ["Página 1"] },
            { at: 2, label: ["Página 2"] },
          ],
        },
      ],
      new Set(),
    ).map(({ section, content }) => [section[0], content]),
    [
      ["Página 1", "Um"],
      ["Página 2", "Dois"],
    ],
  );
});
