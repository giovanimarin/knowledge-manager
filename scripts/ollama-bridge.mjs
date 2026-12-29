// Exposes the host Ollama to the containers through one Unix socket.
// Only the configured models and the two operations the product needs pass.
import { chmodSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const operations = {
  "/api/generate": { limit: 131072, timeout: 180000 },
  "/api/embed": { limit: 32000, timeout: 14000 },
};

export function bridgeRequest(path, input, { answerModels, embedModel }) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  if (path === "/api/embed") {
    if (input.model !== embedModel || typeof input.input !== "string")
      return null;
    // The card is reserved for writing. Search uses the processor.
    return {
      model: input.model,
      input: input.input,
      truncate: false,
      options: { num_gpu: 0 },
      keep_alive: "2h",
    };
  }
  if (
    path !== "/api/generate" ||
    !answerModels.includes(input.model) ||
    input.stream !== false ||
    typeof input.prompt !== "string" ||
    typeof input.system !== "string"
  )
    return null;
  const { temperature = 0, num_predict = 128, num_ctx } = input.options ?? {};
  return {
    model: input.model,
    stream: false,
    think: false,
    system: input.system,
    prompt: input.prompt,
    ...(input.format ? { format: input.format } : {}),
    options: {
      temperature,
      num_predict: Math.min(num_predict, 1024),
      num_ctx: Math.min(num_ctx ?? 8192, 8192),
      seed: 7,
    },
    keep_alive: "2h",
  };
}

// Ollama names a model without a version as "latest".
const versioned = (name) => (name.includes(":") ? name : name + ":latest");

// Only the authorized models that this machine already has.
async function installed(endpoint, { answerModels, embedModel }) {
  const result = await fetch(new URL("/api/tags", endpoint), {
    redirect: "error",
    signal: AbortSignal.timeout(2000),
  });
  if (!result.ok) throw new Error("Ollama " + result.status);
  const names = new Set(
    (await result.json()).models.map(({ name }) => versioned(name)),
  );
  return {
    models: answerModels.filter((model) => names.has(versioned(model))),
    search: names.has(versioned(embedModel)),
  };
}

export function createBridge({ endpoint, ...models }) {
  return createServer(async (request, response) => {
    if (request.method === "GET" && request.url === "/km/models") {
      try {
        const list = JSON.stringify(await installed(endpoint, models));
        response
          .writeHead(200, { "Content-Type": "application/json" })
          .end(list);
      } catch {
        response.writeHead(503).end();
      }
      return;
    }
    const operation = Object.hasOwn(operations, request.url)
      ? operations[request.url]
      : null;
    if (request.method !== "POST" || !operation) {
      response.writeHead(404).end();
      return;
    }
    const closed = new AbortController();
    response.once("close", () => closed.abort());
    try {
      const parts = [];
      let size = 0;
      for await (const part of request) {
        size += part.length;
        if (size > operation.limit) {
          response.writeHead(413, { Connection: "close" }).end();
          return;
        }
        parts.push(part);
      }
      let input;
      try {
        input = JSON.parse(Buffer.concat(parts).toString("utf8"));
      } catch {
        input = null;
      }
      const forwarded = bridgeRequest(request.url, input, models);
      if (!forwarded) {
        response.writeHead(400).end();
        return;
      }
      const result = await fetch(new URL(request.url, endpoint), {
        method: "POST",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(forwarded),
        signal: AbortSignal.any([
          closed.signal,
          AbortSignal.timeout(operation.timeout),
        ]),
      });
      if (!result.ok) throw new Error("Ollama " + result.status);
      // The token history of the model is large and nobody uses it.
      const { context: _context, ...output } = await result.json();
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end(JSON.stringify(output));
    } catch (error) {
      // Questions and documents never reach the log.
      if (!closed.signal.aborted)
        console.error(
          new Date().toISOString(),
          request.url,
          error instanceof Error ? error.name : "error",
        );
      if (!response.headersSent && !response.destroyed)
        response.writeHead(503).end();
    }
  });
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [socket, authorized = "", embedModel] = process.argv.slice(2);
  const answerModels = authorized.split(",").filter(Boolean);
  const endpoint = new URL(
    process.env.KM_OLLAMA_URL || "http://127.0.0.1:11434",
  );
  if (
    !socket?.startsWith("/") ||
    !answerModels.length ||
    !embedModel ||
    endpoint.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)
  )
    throw new Error(
      "Informe socket absoluto, modelos e um Ollama desta máquina",
    );
  const server = createBridge({
    endpoint,
    answerModels,
    embedModel,
  });
  rmSync(socket, { force: true });
  server.listen(socket, () => chmodSync(socket, 0o666));
  const stop = () => {
    server.close(() => process.exit());
    server.closeAllConnections();
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
}
