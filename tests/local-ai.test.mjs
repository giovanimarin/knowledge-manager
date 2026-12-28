import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  localAiTenants,
  modelReleased,
} from "../apps/api/dist/knowledge/rollout.js";
import {
  answerSources,
  visibleAnswer,
} from "../apps/api/dist/conversation/protocol.js";
import { createBridge } from "../scripts/ollama-bridge.mjs";

const tenant = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";

test("local AI is off by default and any malformed entry keeps it off", () => {
  for (const value of [
    undefined,
    "",
    "*",
    "all",
    tenant + ",*",
    tenant + ", " + other,
    tenant.slice(0, 8),
  ])
    assert.equal(localAiTenants(value).size, 0, String(value));
  assert.deepEqual([...localAiTenants(tenant)], [tenant]);
});

test("release needs the exact organization, Ollama and the web chat", () => {
  const listed = localAiTenants(tenant);
  const released = (...rest) => modelReleased(listed, false, ...rest);
  assert.equal(released(tenant, "ollama", true), true);
  assert.equal(released(other, "ollama", true), false);
  assert.equal(released(tenant, "openai", true), false);
  assert.equal(released(tenant, "ollama", false), false);
  assert.equal(modelReleased(new Set(), false, tenant, "ollama", true), false);
});

test("tests, evaluation and generation refuse an unlisted organization", async () => {
  const { generateSelection } =
    await import("../apps/api/dist/knowledge/model.js");
  await assert.rejects(
    generateSelection(
      other,
      { id: other, model: "m", provider: "ollama", settings: {} },
      "pergunta",
      [],
      null,
    ),
    { status: 409 },
  );
});

test("sources read but not cited stay on the server", () => {
  const stored = {
    state: "answered",
    answer: [],
    citations: [{ pageId: "a" }],
    sources: [{ pageId: "a" }, { pageId: "b" }],
  };
  assert.equal("sources" in visibleAnswer(stored), false);
  assert.equal(answerSources(stored).length, 2);
  assert.equal(answerSources({ ...stored, sources: undefined }).length, 1);
});

test("the bridge forwards only configured models and the two operations", async (t) => {
  const received = [];
  const ollama = createServer(async (req, res) => {
    let body = "";
    for await (const part of req) body += part;
    received.push({ url: req.url, body: JSON.parse(body) });
    res.end("{}");
  });
  await new Promise((resolve) => ollama.listen(0, "127.0.0.1", resolve));
  const directory = await mkdtemp(join(tmpdir(), "km-bridge-"));
  const socketPath = join(directory, "ollama.sock");
  const bridge = createBridge({
    endpoint: "http://127.0.0.1:" + ollama.address().port,
    answerModel: "answers",
    checkModel: "review",
    embedModel: "search",
  });
  await new Promise((resolve) => bridge.listen(socketPath, resolve));
  t.after(async () => {
    bridge.close();
    ollama.close();
    await rm(directory, { recursive: true });
  });
  const send = (path, body, method = "POST") =>
    new Promise((resolve, reject) => {
      const req = request({ socketPath, path, method }, (res) => {
        res.resume();
        res.on("end", () => resolve(res.statusCode));
      });
      req.on("error", reject);
      req.end(typeof body === "string" ? body : JSON.stringify(body));
    });
  const answer = { model: "answers", stream: false, system: "s", prompt: "p" };
  assert.equal(await send("/api/generate", answer), 200);
  assert.equal(await send("/api/embed", { model: "search", input: "x" }), 200);
  assert.equal(received.length, 2);
  assert.equal(received[0].body.think, false);
  assert.equal(received[0].body.options.num_gpu, undefined);
  assert.equal(received[1].body.options.num_gpu, 0);
  for (const [path, body, method] of [
    ["/api/generate", { ...answer, model: "other" }],
    ["/api/generate", { ...answer, model: "search" }],
    ["/api/generate", { ...answer, stream: true }],
    ["/api/embed", { model: "answers", input: "x" }],
    ["/api/embed", { model: "search", input: ["x"] }],
    ["/api/generate", "not json"],
    ["/api/pull", { model: "answers" }],
    ["/api/delete", { model: "answers" }],
    ["/api/tags", "", "GET"],
  ])
    assert.ok([400, 404].includes(await send(path, body, method)), path);
  assert.equal(received.length, 2);
});

test("the bridge serves search only to listed organizations", async () => {
  const { embeddingReleased } =
    await import("../packages/foundation/dist/index.js");
  const listed = new Set(["listed"]);
  const bridge = "/km-ai/ollama.sock";
  assert.equal(embeddingReleased("listed", listed, bridge, false), true);
  assert.equal(embeddingReleased("other", listed, bridge, false), false);
  assert.equal(embeddingReleased("other", new Set(), bridge, false), false);
  // An endpoint configured by the operator outside the bridge is unaffected.
  assert.equal(embeddingReleased("other", new Set(), undefined, false), true);
});
