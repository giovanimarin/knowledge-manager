import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { plain } from "../apps/api/dist/gaps/grouping.js";

test("the same words are the same question, whatever the punctuation", () => {
  assert.equal(
    plain("  Qual é o valor do AUXÍLIO?"),
    plain("qual e o valor do auxilio"),
  );
  assert.notEqual(plain("Quem aprova férias?"), plain("Quem aprova compras?"));
});

test("questions that shaped the instructions are not measured", () => {
  const { tuning, measurement } = JSON.parse(
    readFileSync("tests/fixtures/similar-questions.json", "utf8"),
  );
  const seen = new Set(tuning.flatMap(([a, b]) => [plain(a), plain(b)]));
  for (const [a, b] of measurement)
    assert.ok(!seen.has(plain(a)) && !seen.has(plain(b)));
});
