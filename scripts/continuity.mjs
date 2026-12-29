// Someone browses, asks and sends a file while the operator does something.
// Nothing may fail because of it, and no container may restart.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";

export function client(base, token) {
  return async (method, path, body, { status = 200, headers = {} } = {}) => {
    const file = body instanceof Uint8Array;
    const response = await fetch(base + "/v1" + path, {
      method,
      headers: {
        ...(token ? { Authorization: "Bearer " + token } : {}),
        ...(body
          ? {
              "Content-Type": file
                ? "application/octet-stream"
                : "application/json",
            }
          : {}),
        ...headers,
      },
      ...(body ? { body: file ? body : JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30000),
    });
    const text = await response.text();
    const accepted = status === 200 ? response.ok : response.status === status;
    assert.ok(accepted, `${method} ${path}: ${response.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
}

export async function ask(call, scope, message) {
  const { id } = await call("POST", "/conversations", { title: "Ensaio" });
  await call(
    "POST",
    `/conversations/${id}/turns`,
    { message, scope },
    { headers: { "Idempotency-Key": randomUUID() } },
  );
  for (let i = 0; i < 300; i++) {
    const [turn] = (await call("GET", "/conversations/" + id)).turns;
    if (!["queued", "running"].includes(turn.state)) return turn;
    await pause(100);
  }
  assert.fail("The question had no end");
}

export async function publish(call, spaceId, title, content) {
  const job = await call("POST", "/wiki/import-jobs", {
    format: "markdown",
    spaceId,
    items: [{ title, content }],
  });
  const { items } = await call("GET", "/wiki/import-jobs/" + job.id);
  const page = await call("GET", "/wiki/pages/" + items[0].id);
  await call("POST", `/editor/pages/${page.id}/publication`, {
    expectedRevision: page.revision,
  });
  return page.id;
}

// Does not block, so connections closed meanwhile are noticed.
export const make = async (...parameters) =>
  (await promisify(execFile)("make", parameters, { maxBuffer: 2 ** 26 }))
    .stdout;

// Looks inside the disposable installation.
export const database = (text) =>
  execFileSync(
    "docker",
    [
      "exec",
      process.env.COMPOSE_PROJECT_NAME + "-db-1",
      ...["psql", "-X", "-v", "ON_ERROR_STOP=1", "-U", "km_bootstrap"],
      ...["-d", "km", "-Atqc", text],
    ],
    { encoding: "utf8" },
  ).trim();

export function containers(project = process.env.COMPOSE_PROJECT_NAME) {
  const ids = execFileSync(
    "docker",
    ["ps", "-aq", "--filter", "label=com.docker.compose.project=" + project],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n");
  return execFileSync(
    "docker",
    ["inspect", "-f", "{{.Name}} {{.Id}} {{.State.StartedAt}}", ...ids],
    { encoding: "utf8" },
  )
    .trim()
    .split("\n")
    .filter((line) => /-(api|worker|web|db|redis)-/.test(line))
    .sort();
}

// Returns a function that ends the routine and gives the times it measured.
export async function everydayUse(base, token, { space, question, answered }) {
  const call = client(base, token);
  const before = containers();
  assert.equal(before.length, 5);
  const times = { browse: [], search: [], chat: [], upload: [] };
  const failures = [];
  let ending = false;
  const repeat = async (name, action) => {
    while (!ending) {
      const started = performance.now();
      try {
        await action();
        times[name].push(performance.now() - started);
      } catch (error) {
        const at = Math.round((started - beginning) / 1000);
        failures.push(`${name}, aos ${at} s: ${error.message}`);
      }
      await pause(250);
    }
  };
  const step = 1024 * 1024;
  const { id } = await call("POST", "/sources/uploads", {
    space,
    name: `rotina-${randomUUID()}.txt`,
    size: 2048 * step,
    modified: 1,
  });
  let at = 0;
  let asked = 0;
  const found = async () =>
    (
      await call(
        "GET",
        "/search?" +
          new URLSearchParams({
            // The search by words looks for all of them.
            q: question.match(/\w+/g).at(-1),
            mode: "lexical",
          }),
      )
    ).results.length > 0;
  // The page may have been published a moment ago. From the first answer on,
  // none may fail.
  for (let i = 0; ; i++) {
    if (
      (await found()) &&
      answered((await ask(call, space, `${question} Antes.`)).answer)
    )
      break;
    assert.ok(i < 60, "The page was not prepared");
    await pause(500);
  }
  const beginning = performance.now();
  const loops = [
    repeat("browse", async () => {
      const page = await fetch(base + "/");
      assert.equal(page.status, 200);
      await page.arrayBuffer();
      await call("GET", "/wiki/pages");
      await call("GET", "/sources");
    }),
    repeat("search", async () => assert.ok(await found())),
    repeat("chat", async () => {
      const turn = await ask(
        call,
        space,
        // A new text each time, so none is answered from memory, but the same
        // words: without a model, the search measures them one by one.
        question + "?".repeat(++asked),
      );
      assert.equal(turn.state, "completed");
      assert.ok(answered(turn.answer), JSON.stringify(turn.answer));
    }),
    repeat("upload", async () => {
      const { received } = await call(
        "POST",
        `/sources/uploads/${id}/parts?at=${at}`,
        Buffer.alloc(step, 97),
      );
      assert.equal(received, at + step);
      at = received;
    }),
  ];
  return async () => {
    ending = true;
    await Promise.all(loops);
    await call("DELETE", "/sources/uploads/" + id);
    assert.deepEqual(failures, []);
    for (const [name, list] of Object.entries(times))
      assert.ok(list.length > 1, "Nothing measured for " + name);
    assert.deepEqual(containers(), before);
    return times;
  };
}

export const summary = (times) =>
  Object.entries(times)
    .map(([name, list]) => {
      const sorted = [...list].sort((a, b) => a - b);
      const at = (part) =>
        Math.round(sorted[Math.floor(part * (sorted.length - 1))]);
      return `${name} ${list.length}×, mediana ${at(0.5)} ms, p95 ${at(0.95)} ms`;
    })
    .join("; ");
