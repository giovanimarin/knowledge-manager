import assert from "node:assert/strict";
import { appendFileSync, chmodSync } from "node:fs";
import { createServer } from "node:http";

const [socket, port, report] = process.argv.slice(2);
const model = process.env.KM_FR_MODEL_TAG;
assert.ok(model && /^\d+$/.test(port));
const server = createServer(async (request, response) => {
  if (request.method !== "POST" || request.url !== "/api/generate") {
    response.writeHead(404).end();
    return;
  }
  const abort = new AbortController();
  response.once("close", () => abort.abort());
  try {
    let body = "";
    for await (const chunk of request) {
      body += chunk.toString();
      if (Buffer.byteLength(body) > 131072) {
        response.writeHead(413).end();
        return;
      }
    }
    const payload = JSON.parse(body);
    if (payload.model !== model || payload.stream !== false) {
      response.writeHead(400).end();
      return;
    }
    const result = await fetch("http://127.0.0.1:" + port + "/api/generate", {
      method: "POST",
      redirect: "error",
      body,
      headers: { "Content-Type": "application/json" },
      signal: AbortSignal.any([abort.signal, AbortSignal.timeout(90000)]),
    });
    const data = await result.text();
    if (!result.ok) {
      response.writeHead(502).end();
      return;
    }
    const returned = JSON.parse(data);
    assert.equal(returned.model, model);
    appendFileSync(
      report,
      JSON.stringify({
        model,
        completed: returned.done === true,
        input: returned.prompt_eval_count,
        output: returned.eval_count,
      }) + "\n",
    );
    response.writeHead(200, { "Content-Type": "application/json" }).end(data);
  } catch {
    if (!response.destroyed) response.writeHead(502).end();
  }
});
server.listen(socket, () => chmodSync(socket, 0o666));
