// Exposes the host Ollama to the containers through one Unix socket.
// Only the configured models and the two operations the product needs pass.
import { chmodSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";

const operations = {
  "/api/generate": { limit: 131072, timeout: 180000 },
  "/api/embed": { limit: 32000, timeout: 14000 },
};

export function bridgeRequest(
  path,
  input,
  { answerModel, checkModel, embedModel },
) {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  if (path === "/api/embed") {
    if (input.model !== embedModel || typeof input.input !== "string")
      return null;
    // The card is reserved for writing. Search and review use the processor.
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
    ![answerModel, checkModel].includes(input.model) ||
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
      ...(input.model === answerModel ? {} : { num_gpu: 0 }),
    },
    keep_alive: "2h",
  };
}

export function createBridge({ endpoint, ...models }) {
  return createServer(async (request, response) => {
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
      const output = await result.text();
      if (!result.ok) throw new Error("Ollama " + result.status);
      response
        .writeHead(200, { "Content-Type": "application/json" })
        .end(output);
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
  const [socket, answerModel, checkModel, embedModel] = process.argv.slice(2);
  const endpoint = new URL(
    process.env.KM_OLLAMA_URL || "http://127.0.0.1:11434",
  );
  if (
    !socket?.startsWith("/") ||
    !answerModel ||
    !checkModel ||
    !embedModel ||
    endpoint.protocol !== "http:" ||
    !["127.0.0.1", "localhost", "[::1]"].includes(endpoint.hostname)
  )
    throw new Error(
      "Informe socket absoluto, modelos e um Ollama desta máquina",
    );
  const server = createBridge({
    endpoint,
    answerModel,
    checkModel,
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
