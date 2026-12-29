// Measures whether questions without an answer are joined only when one answer
// serves both. Uses the code of the API with the model of this machine.
//   KM_AI_RUN_DIR=<folder of the bridge> node scripts/question-grouping-evaluation.mjs measurement
// The "tuning" pairs shaped the instructions. The "measurement" ones did not.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { answering } from "../tests/answering.mjs";

const [set = "measurement", model = "qwen3.5:4b"] = process.argv.slice(2);
const tenant = randomUUID();
const socket = process.env.KM_AI_RUN_DIR + "/ollama.sock";
Object.assign(process.env, {
  KM_RAG_MODEL_SOCKET: socket,
  KM_INGEST_EMBED_SOCKET: socket,
  KM_INGEST_EMBED_MODEL: "bge-m3",
  KM_INGEST_EMBED_DIMENSION: "1024",
});
const { sameQuestion } = await import("../apps/api/dist/knowledge/model.js");
const { close } = await import("../apps/api/dist/gaps/grouping.js");
const { selectEmbedding } =
  await import("../packages/foundation/dist/index.js");
const pairs = JSON.parse(
  readFileSync("tests/fixtures/similar-questions.json", "utf8"),
)[set];
assert.ok(pairs, "Unknown set " + set);
const tx = answering(() => [{ enabled: true }]);
const embedding = await selectEmbedding(
  tx,
  { version: 1, model: "bge-m3", dimension: 1024 },
  tenant,
);
const counts = { joined: 0, apart: 0, wronglyJoined: 0, wronglyApart: 0 };
const times = [];
for (const [existing, asked, expected] of pairs) {
  const started = performance.now();
  const [first, second] = [
    await embedding.vector(existing),
    await embedding.vector(asked),
  ];
  const similarity = first.reduce((sum, v, i) => sum + v * second[i], 0);
  const same =
    similarity >= close &&
    (
      await sameQuestion(
        { tx, tenant },
        { provider: "ollama", model, settings: {} },
        asked,
        existing,
        AbortSignal.timeout(60000),
      )
    ).same;
  times.push(performance.now() - started);
  const result =
    same === expected
      ? same
        ? "joined"
        : "apart"
      : same
        ? "wronglyJoined"
        : "wronglyApart";
  counts[result]++;
  if (same !== expected) console.log(result, JSON.stringify([existing, asked]));
}
times.sort((a, b) => a - b);
console.log(
  JSON.stringify({
    set,
    pairs: pairs.length,
    ...counts,
    medianMs: Math.round(times[times.length >> 1]),
  }),
);
process.exit();
