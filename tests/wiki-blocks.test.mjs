import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import {
  applyEdits,
  blockText,
  parseBlocks,
  reconcileBlocks,
} from "../apps/api/dist/wiki/block-text.js";

const block = (text, more = {}) => ({ id: randomUUID(), text, ...more });
const rich = () => [
  block("Primeira linha", { kind: "text" }),
  block("Item|Valor\nUm|1", { kind: "table" }),
  block("flowchart LR\nA --> B", { kind: "mermaid" }),
  block("Conferir", { kind: "checklist", checked: true }),
  block("", { kind: "image", url: "https://example.invalid/a.png" }),
  block("Texto de\nduas linhas", { kind: "text" }),
  block("Manual", { kind: "link", url: "https://example.invalid/manual" }),
];
const page = (blocks) => ({ blocks, content: blockText(blocks) });

test("the same text gives back the same blocks", () => {
  const blocks = rich();
  assert.deepEqual(reconcileBlocks(blockText(blocks), blocks), blocks);
  assert.deepEqual(applyEdits([], page(blocks)), blocks);
});

test("a changed line keeps the block, its kind and everything around it", () => {
  const blocks = rich();
  const text = blockText(blocks);
  for (const [from, to, index] of [
    ["Um|1", "Um|2", 1],
    ["Item|Valor", "Item|Total", 1],
    ["A --> B", "A --> B\nB --> C", 2],
    ["Conferir", "Conferir tudo", 3],
    ["Texto de", "Texto com", 5],
    ["Manual", "Manual novo", 6],
  ]) {
    const result = reconcileBlocks(text.replace(from, to), blocks);
    // A line added after the last one of a block starts another block.
    const extra = to.split("\n").length - 1;
    assert.equal(result.length, blocks.length + extra);
    for (const [place, before] of blocks.entries()) {
      const after = result[place > index ? place + extra : place];
      const { text: was, ...kept } = before;
      const { text: is, ...same } = after;
      assert.deepEqual(same, kept);
      assert.equal(
        is,
        place === index ? was.replace(from, extra ? from : to) : was,
      );
    }
  }
});

test("new and removed lines do not disturb the other blocks", () => {
  const blocks = rich();
  const lines = blockText(blocks).split("\n");
  const added = reconcileBlocks(
    ["Antes de tudo", ...lines, "Depois de tudo"].join("\n"),
    blocks,
  );
  assert.deepEqual(added.slice(1, -1), blocks);
  assert.equal(added[0].text, "Antes de tudo");
  assert.equal(added.at(-1).text, "Depois de tudo");
  assert.deepEqual(
    reconcileBlocks(lines.slice(1).join("\n"), blocks),
    blocks.slice(1),
  );
  const inside = reconcileBlocks(
    blockText(blocks).replace("Item|Valor\n", "Item|Valor\nZero|0\n"),
    blocks,
  );
  assert.equal(inside[1].text, "Item|Valor\nZero|0\nUm|1");
  assert.equal(inside[1].kind, "table");
  assert.equal(inside.length, blocks.length);
});

test("an edit touches only the blocks it names", () => {
  const blocks = rich();
  const result = applyEdits(
    [
      { blocks: [blocks[1].id], text: "Item|Valor\r\nUm|1\r\nDois|2" },
      { blocks: [blocks[5].id], text: "Texto de\nduas linhas\nMais uma" },
      { blocks: [], text: "No fim" },
    ],
    page(blocks),
  );
  assert.deepEqual(result[1], {
    ...blocks[1],
    text: "Item|Valor\nUm|1\nDois|2",
  });
  assert.deepEqual(result[5], blocks[5]);
  assert.equal(result[6].text, "Mais uma");
  assert.equal(result.at(-1).text, "No fim");
  for (const index of [0, 2, 3, 4])
    assert.deepEqual(result[index], blocks[index]);
  assert.deepEqual(result[7], blocks[6]);
});

test("two equal texts never trade places", () => {
  const image = block("Foto", {
    kind: "image",
    url: "https://example.invalid/a.png",
  });
  const blocks = [block("Foto"), image, block("Foto")];
  assert.deepEqual(
    applyEdits([{ blocks: [blocks[0].id], text: "" }], page(blocks)),
    blocks.slice(1),
  );
});

test("edits that mix, repeat or invent blocks are refused", () => {
  const blocks = rich();
  const [text, table, , , , other] = blocks.map(({ id }) => id);
  for (const edits of [
    {},
    [{ blocks: [randomUUID()], text: "a" }],
    [{ blocks: [text, table], text: "a" }],
    [{ blocks: [text, other], text: "a" }],
    [
      { blocks: [text], text: "a" },
      { blocks: [text], text: "b" },
    ],
    [
      { blocks: [], text: "a" },
      { blocks: [], text: "b" },
    ],
    [{ blocks: [text], text: "a\0" }],
    [{ blocks: [text], text: "a".repeat(50000) }],
    [{ blocks: [text] }],
  ])
    assert.throws(() => applyEdits(edits, page(blocks)), { status: 400 });
});

test("a page from before the editor keeps its text", () => {
  const old = { blocks: [], content: "Uma\nDuas" };
  assert.equal(blockText(applyEdits([], old)), old.content);
  assert.equal(
    blockText(applyEdits([{ blocks: [], text: "Uma\nTrês" }], old)),
    "Uma\nTrês",
  );
});

test("blocks sent without a kind keep the one they had", () => {
  const blocks = rich();
  const sent = blocks.map(({ id, text }) => ({ id, text }));
  assert.deepEqual(parseBlocks(sent, blocks), blocks);
  assert.equal(parseBlocks(sent)[1].kind, "text");
});

test("the ceilings keep the text and answer quickly", () => {
  const long = Array.from({ length: 5000 }, (_, line) => "l" + line);
  const blocks = reconcileBlocks(long.join("\n"), []);
  assert.equal(blocks.length, 300);
  assert.equal(blockText(blocks), long.join("\n"));
  const started = performance.now();
  const changed = long.map((line) => line + "x").join("\n");
  assert.equal(blockText(reconcileBlocks(changed, blocks)), changed);
  assert.ok(performance.now() - started < 2000);
  // The size is counted for the whole request.
  const two = [block("a"), block("b|c", { kind: "table" })];
  assert.throws(
    () =>
      applyEdits(
        two.map(({ id }) => ({ blocks: [id], text: "a".repeat(30000) })),
        page(two),
      ),
    { status: 400 },
  );
  assert.throws(
    () =>
      applyEdits(
        [{ blocks: [], text: "Mais" }],
        page(
          Array.from({ length: 300 }, () => block("a|b", { kind: "table" })),
        ),
      ),
    { status: 400 },
  );
});
