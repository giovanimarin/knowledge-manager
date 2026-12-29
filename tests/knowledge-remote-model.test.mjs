import assert from "node:assert/strict";
import { test } from "node:test";
import {
  requestRemoteSelection,
  validateEndpoint,
} from "../apps/api/dist/knowledge/remote-model.js";
import { generateSelection } from "../apps/api/dist/knowledge/model.js";

const selected = '{"disposition":"partial","indices":[0]}';
const chat = {
  choices: [{ message: { content: selected } }],
  usage: { prompt_tokens: 21, completion_tokens: 4 },
};
const profile = (provider, endpoint_alias = null) => ({
  id: "test-profile",
  model: "test-model",
  provider,
  endpoint_alias,
  credential_ciphertext: null,
  settings: {},
});
const cases = [
  ["openai", null, "api.openai.com", "Authorization", "Bearer synthetic", chat],
  [
    "openai-compatible",
    "test",
    "gateway.example.test",
    "Authorization",
    "Bearer synthetic",
    chat,
  ],
  [
    "azure-openai",
    "sample",
    "sample.openai.azure.com",
    "api-key",
    "synthetic",
    chat,
  ],
  [
    "anthropic",
    null,
    "api.anthropic.com",
    "x-api-key",
    "synthetic",
    {
      content: [{ text: selected }],
      usage: { input_tokens: 21, output_tokens: 4 },
    },
  ],
  [
    "gemini",
    null,
    "generativelanguage.googleapis.com",
    "x-goog-api-key",
    "synthetic",
    {
      candidates: [{ content: { parts: [{ text: selected }] } }],
      usageMetadata: { promptTokenCount: 21, candidatesTokenCount: 4 },
    },
  ],
  [
    "bedrock",
    "us-east-1",
    "bedrock-runtime.us-east-1.amazonaws.com",
    "Authorization",
    "Bearer synthetic",
    {
      output: { message: { content: [{ text: selected }] } },
      usage: { inputTokens: 21, outputTokens: 4 },
    },
  ],
];

test("each remote adapter builds provider-specific HTTPS requests and normalizes output", async () => {
  const prior = process.env.KM_RAG_COMPATIBLE_ENDPOINTS;
  process.env.KM_RAG_COMPATIBLE_ENDPOINTS = JSON.stringify({
    test: "https://gateway.example.test/v1/chat/completions",
  });
  try {
    for (const [
      provider,
      alias,
      host,
      header,
      authentication,
      response,
    ] of cases) {
      const result = await requestRemoteSelection(
        profile(provider, alias),
        "synthetic",
        "Trusted rules",
        "Untrusted corpus",
        new AbortController().signal,
        async (destination, init) => {
          assert.equal(new URL(destination).hostname, host);
          assert.equal(new URL(destination).protocol, "https:");
          assert.equal(init.redirect, "error");
          assert.equal(init.headers[header], authentication);
          const body = JSON.parse(init.body);
          assert.match(JSON.stringify(body), /Trusted rules/);
          assert.match(JSON.stringify(body), /Untrusted corpus/);
          assert.ok(!init.body.includes("synthetic"));
          return Response.json(response);
        },
      );
      assert.deepEqual(result, { text: selected, input: 21, output: 4 });
    }
  } finally {
    if (prior === undefined) delete process.env.KM_RAG_COMPATIBLE_ENDPOINTS;
    else process.env.KM_RAG_COMPATIBLE_ENDPOINTS = prior;
  }
});

test("remote adapter rejects arbitrary destinations, limits payloads, redacts errors and forwards abort", async () => {
  assert.throws(() => validateEndpoint(profile("azure-openai", "bad.invalid")));
  assert.throws(() =>
    validateEndpoint(profile("openai-compatible", "https://bad.invalid")),
  );
  const controller = new AbortController();
  const request = (send) =>
    requestRemoteSelection(
      profile("openai"),
      "synthetic",
      "rules",
      "input",
      controller.signal,
      send,
    );
  await assert.rejects(
    request(
      async () => new Response("provider echoed secret", { status: 429 }),
    ),
    (error) => error.status === 429 && !error.message.includes("secret"),
  );
  await assert.rejects(
    request(async () => new Response("x".repeat(65537))),
    { status: 502 },
  );
  await assert.rejects(
    request(async (_destination, { signal }) => {
      controller.abort();
      signal.throwIfAborted();
    }),
    { name: "AbortError" },
  );
  await assert.rejects(
    generateSelection(
      { tenant: "tenant" },
      profile("openai"),
      "question",
      [],
      null,
    ),
    { status: 409 },
  );
});
