import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  modelAllowed,
  refusePausedAi,
} from "../apps/api/dist/knowledge/rollout.js";
import { localModels } from "../apps/api/dist/knowledge/local-ai.js";
import {
  embeddingReleased,
  localAiReleased,
} from "../packages/foundation/dist/index.js";
import { answering } from "./answering.mjs";
import {
  answerSources,
  visibleAnswer,
} from "../apps/api/dist/conversation/protocol.js";
import { createBridge } from "../scripts/ollama-bridge.mjs";

const tenant = "11111111-1111-4111-8111-111111111111";
const other = "22222222-2222-4222-8222-222222222222";

const standing = (query) => query.sql.includes("billing_stage");

// Answers the release query as the database would, or fails like it.
const scope = (released, organization = tenant, paused = false) => ({
  tenant: organization,
  tx: answering((query) => {
    if (standing(query)) return paused === null ? [] : [{ paused }];
    if (released instanceof Error) throw released;
    return released === undefined ? [] : [{ enabled: released }];
  }),
});

test("local AI is off without a decision, when withdrawn and when unreadable", async () => {
  assert.equal(await localAiReleased(scope(undefined).tx, tenant), false);
  assert.equal(await localAiReleased(scope(false).tx, tenant), false);
  assert.equal(await localAiReleased(scope(true).tx, tenant), true);
  await assert.rejects(modelAllowed(scope(new Error("down"))));
});

test("release needs the exact organization, Ollama and the web chat", async () => {
  assert.equal(await modelAllowed(scope(true), "ollama", true), true);
  assert.equal(await modelAllowed(scope(undefined, other)), false);
  assert.equal(await modelAllowed(scope(true), "openai", true), false);
  assert.equal(await modelAllowed(scope(true), "ollama", false), false);
  const asked = [];
  await localAiReleased(
    answering((query) => {
      asked.push(query);
      return [];
    }),
    other,
  );
  assert.deepEqual(asked[0].parameters, [other]);
});

test("the decision is read again at each use", async () => {
  const answers = [true, false];
  const changing = {
    tenant,
    tx: answering((query) =>
      standing(query) ? [{ paused: false }] : [{ enabled: answers.shift() }],
    ),
  };
  assert.equal(await modelAllowed(changing), true);
  assert.equal(await modelAllowed(changing), false);
});

test("late payment pauses a released organization, and so does not knowing", async () => {
  assert.equal(await modelAllowed(scope(true, tenant, true)), false);
  assert.equal(await modelAllowed(scope(true, tenant, null)), false);
  await refusePausedAi(scope(true));
  await assert.rejects(refusePausedAi(scope(true, tenant, true)), {
    status: 403,
    reason: "ai_paused",
  });
});

test("tests, evaluation and generation refuse an organization without release", async () => {
  const { generateSelection } =
    await import("../apps/api/dist/knowledge/model.js");
  await assert.rejects(
    generateSelection(
      scope(undefined, other),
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
    if (req.url === "/api/tags")
      return res.end(
        JSON.stringify({
          models: [{ name: "answers:latest" }, { name: "private:7b" }],
        }),
      );
    received.push({ url: req.url, body: JSON.parse(body) });
    res.end("{}");
  });
  await new Promise((resolve) => ollama.listen(0, "127.0.0.1", resolve));
  const directory = await mkdtemp(join(tmpdir(), "km-bridge-"));
  const socketPath = join(directory, "ollama.sock");
  const bridge = createBridge({
    endpoint: "http://127.0.0.1:" + ollama.address().port,
    answerModels: ["answers", "absent:4b"],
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
    ["/km/models", ""],
  ])
    assert.ok([400, 404].includes(await send(path, body, method)), path);
  assert.equal(received.length, 2);
  // The list tells only the authorized models that exist here.
  assert.deepEqual(await localModels(socketPath), {
    state: "ready",
    models: ["answers"],
    search: false,
  });
  ollama.closeAllConnections();
  await new Promise((resolve) => ollama.close(resolve));
  assert.equal((await localModels(socketPath)).state, "stopped");
  assert.equal(
    (await localModels(join(directory, "none.sock"))).state,
    "disconnected",
  );
});

test("the bridge serves search only to released organizations", async () => {
  const bridge = "/km-ai/ollama.sock";
  const released = (value, socket) =>
    embeddingReleased(scope(value).tx, tenant, socket, false);
  assert.equal(await released(true, bridge), true);
  assert.equal(await released(false, bridge), false);
  assert.equal(await released(undefined, bridge), false);
  // An endpoint configured by the operator outside the bridge is unaffected.
  assert.equal(await released(undefined, undefined), true);
});
