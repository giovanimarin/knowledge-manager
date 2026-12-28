// Measures written answers through the public chat API.
//   prepare STATE FIXTURE   signs in, imports and publishes the frozen corpus
//   run STATE FIXTURE OUT   asks every question once, each in a new conversation
//   isolate STATE OTHER   checks access loss, new versions and a second organization
//   score FIXTURE OUT [REVIEW]   computes the metrics from the recorded run
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { setTimeout as pause } from "node:timers/promises";

const { URI } = createRequire(
  new URL("../apps/api/package.json", import.meta.url),
)("otpauth");
const [mode, ...args] = process.argv.slice(2);
const json = (path) => JSON.parse(readFileSync(path, "utf8"));
const save = (path, value) =>
  writeFileSync(path, JSON.stringify(value, null, 2) + "\n", { mode: 0o600 });
const base = process.env.KM_BASE_URL;

const git = (...parameters) =>
  execFileSync("git", parameters, { encoding: "utf8", maxBuffer: 2 ** 26 });

function corpus({ commit, include, exclude }) {
  assert.deepEqual(include, ["README.md", "docs/**/*.md"]);
  return git("ls-tree", "-r", "--name-only", commit, "README.md", "docs")
    .split("\n")
    .filter((path) => path.endsWith(".md") && !exclude.includes(path))
    .map((path) => ({ path, content: git("show", commit + ":" + path) }));
}

async function call(token, method, path, body, key, status) {
  const response = await fetch(base + "/v1" + path, {
    method,
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(key ? { "Idempotency-Key": key } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(20000),
  });
  assert.ok(
    status ? response.status === status : response.ok,
    method + " " + path + " → " + response.status,
  );
  return response.json();
}

// STATE holds {tenant,email,password} and gains the authenticator and session.
async function session(state, path) {
  if (state.refresh) {
    const renewed = await call(null, "POST", "/sessions/refresh", {
      refreshToken: state.refresh,
    }).catch(() => null);
    if (renewed) {
      state.refresh = renewed.refreshToken;
      save(path, state);
      return renewed.accessToken;
    }
  }
  const { tenant, email, password } = state;
  let started = await call(null, "POST", "/sessions", {
    orgHint: tenant,
    email,
    password,
  });
  if (!state.totp) {
    const { uri } = await call(started.accessToken, "POST", "/mfa/enroll", {});
    state.totp = uri;
    save(path, state);
    await call(started.accessToken, "POST", "/mfa/confirm", {
      code: URI.parse(uri).generate(),
    });
  } else if (started.challenge)
    started = await call(null, "POST", "/mfa/challenge", {
      challenge: started.challenge,
      code: URI.parse(state.totp).generate(),
    });
  state.refresh = started.refreshToken;
  save(path, state);
  return started.accessToken;
}

async function prepare(path, fixturePath) {
  const state = json(path);
  const token = await session(state, path);
  const documents = corpus(json(fixturePath).corpus);
  const space = await call(token, "POST", "/wiki/spaces", {
    title: "Documentação pública",
  });
  state.space = space.id;
  state.pages = {};
  for (const { path: title, content } of documents) {
    const imported = await call(token, "POST", "/wiki/import-jobs", {
      format: "markdown",
      spaceId: space.id,
      items: [{ title, content }],
    });
    const job = await call(token, "GET", "/wiki/import-jobs/" + imported.id);
    const page = await call(token, "GET", "/wiki/pages/" + job.items[0].id);
    await call(token, "POST", "/editor/pages/" + page.id + "/publication", {
      expectedRevision: page.revision,
    });
    state.pages[page.id] = title;
  }
  save(path, state);
  console.log(documents.length + " documentos publicados");
}

async function ask(token, scope, question) {
  const { id: conversation } = await call(token, "POST", "/conversations", {
    title: "Medição",
  });
  const started = performance.now();
  await call(
    token,
    "POST",
    "/conversations/" + conversation + "/turns",
    { message: question, scope },
    randomUUID(),
  );
  for (;;) {
    await pause(500);
    const { turns } = await call(
      token,
      "GET",
      "/conversations/" + conversation,
    );
    const [turn] = turns;
    if (!["queued", "running"].includes(turn.state))
      return {
        conversation,
        turn: turn.id,
        state: turn.state,
        answer: turn.answer,
        seconds: Math.round((performance.now() - started) / 100) / 10,
      };
  }
}

async function run(path, fixturePath, out) {
  const state = json(path);
  const fixture = json(fixturePath);
  const documents = new Map(
    corpus(fixture.corpus).map(({ path: name, content }) => [name, content]),
  );
  const results = [];
  for (const { id, question } of fixture.questions) {
    const token = await session(state, path);
    const result = await ask(token, state.space, question);
    const citations = [];
    for (const source of result.answer?.citations ?? []) {
      const opened = await call(token, "GET", source.href.slice(3)).catch(
        () => null,
      );
      const document = state.pages[source.pageId];
      citations.push({
        document,
        excerpt: source.excerpt,
        quotes: source.quotes,
        opens: opened?.excerpt === source.excerpt,
        inCorpus: !!documents
          .get(document)
          ?.normalize("NFC")
          .includes(source.excerpt),
      });
    }
    results.push({
      id,
      question,
      state: result.answer?.state ?? result.state,
      seconds: result.seconds,
      answer: result.answer?.answer ?? [],
      citations,
    });
    save(out, { version: fixture.version, model: state.model, results });
    console.log(
      id,
      results.at(-1).state,
      result.seconds + "s",
      results
        .at(-1)
        .answer.map(({ text }) => text)
        .join(" | "),
    );
  }
}

// A code is accepted once, so the next one may be needed after a sign-in.
async function stepUp(token, { totp }) {
  for (let attempt = 0; ; attempt++) {
    const accepted = await call(token, "POST", "/mfa/step-up", {
      code: URI.parse(totp).generate(),
    }).catch((error) => {
      if (attempt === 4) throw error;
    });
    if (accepted) return;
    await pause(10000);
  }
}

async function isolate(path, otherPath) {
  const state = json(path);
  const other = json(otherPath);
  const token = await session(state, path);
  const foreign = await session(other, otherPath);
  await stepUp(token, state);
  const passed = (label) => console.log("ok  " + label);
  const me = await call(token, "GET", "/me");
  const publish = async (page, content) => {
    if (content) {
      const { revision } = await call(token, "GET", "/wiki/pages/" + page);
      await call(token, "PATCH", "/wiki/pages/" + page, { revision, content });
    }
    const { revision } = await call(token, "GET", "/wiki/pages/" + page);
    await call(token, "POST", "/editor/pages/" + page + "/publication", {
      expectedRevision: revision,
    });
  };
  const space = await call(token, "POST", "/wiki/spaces", {
    title: "Ensaio de acesso " + randomUUID().slice(0, 8),
  });
  const page = async (title, content) => {
    const { id } = await call(token, "POST", "/wiki/pages", {
      spaceId: space.id,
      title,
      content,
    });
    await publish(id);
    return id;
  };
  const cited = await page(
    "Visitas",
    "Cada sala permite dois visitantes por vez.",
  );
  const uncited = await page(
    "Salas e visitas",
    "As salas de visitas ficam no segundo andar.",
  );
  const question = "Quantos visitantes cada sala permite por vez?";
  const indexed = async (text) => {
    for (let attempt = 0; attempt < 90; attempt++) {
      const found = await call(
        token,
        "GET",
        "/search?" + new URLSearchParams({ q: text, scope: space.id }),
      );
      if (JSON.stringify(found).includes(text)) return;
      await pause(1000);
    }
    assert.fail("Não indexado: " + text);
  };
  await indexed("Cada sala permite dois visitantes por vez.");
  await indexed("As salas de visitas ficam no segundo andar.");
  const asked = await ask(token, space.id, question);
  assert.equal(asked.answer?.state, "answered");
  assert.deepEqual(
    [...new Set(asked.answer.citations.map(({ pageId }) => pageId))],
    [cited],
  );
  assert.equal(asked.answer.sources, undefined);
  assert.ok(!JSON.stringify(asked.answer).includes("segundo andar"));
  passed("a resposta cita só a página usada e não expõe as demais lidas");
  const read = async () => {
    const { turns } = await call(
      token,
      "GET",
      "/conversations/" + asked.conversation,
    );
    return turns[0];
  };
  for (const value of ["helpful", "unhelpful"])
    await call(token, "POST", "/turns/" + asked.turn + "/feedback", { value });
  assert.equal((await read()).feedback, "unhelpful");
  passed("avaliação registrada na resposta");

  const role = await call(token, "POST", "/roles", {
    name: "Leitura " + randomUUID().slice(0, 8),
    actions: ["content.read"],
  });
  const deny = await call(token, "POST", "/grants", {
    roleId: role.id,
    memberId: me.id,
    resourceId: uncited,
    effect: "deny",
  });
  const hidden = await read();
  assert.equal(hidden.answer, null);
  assert.ok(!JSON.stringify(hidden).includes("dois visitantes"));
  passed("perder acesso a uma fonte lida e não citada esconde a resposta");
  await call(token, "DELETE", "/grants/" + deny.id);
  assert.equal((await read()).answer?.state, "answered");
  passed("a resposta volta com o acesso");

  await publish(cited, "Cada sala permite quatro visitantes por vez.");
  const changed = await read();
  assert.equal(changed.answer?.citations[0].changed, true);
  assert.match(changed.answer.answer[0].text, /dois|2/i);
  passed("versão nova: a resposta antiga abre com o aviso de fonte alterada");
  await indexed("Cada sala permite quatro visitantes por vez.");
  const renewed = await ask(token, space.id, question);
  assert.match(renewed.answer.answer[0].text, /quatro|4/i);
  assert.equal(renewed.answer.citations[0].changed, false);
  passed("nova pergunta usa a versão nova, sem aviso");

  const past = await ask(
    token,
    space.id,
    "O que mudou na quantidade de visitantes por sala?",
  );
  const reopen = async ({ conversation }) =>
    (await call(token, "GET", "/conversations/" + conversation)).turns[0];
  assert.equal(past.answer?.state, "history");
  assert.match(past.answer.answer[0].text, /dois[^]*quatro/);
  assert.equal(past.answer.changed, undefined);
  const closed = await call(token, "POST", "/grants", {
    roleId: role.id,
    memberId: me.id,
    resourceId: cited,
    effect: "deny",
  });
  assert.equal((await reopen(past)).answer, null);
  await call(token, "DELETE", "/grants/" + closed.id);
  assert.equal((await reopen(past)).answer?.state, "history");
  passed("o que mudou: resposta com as duas versões segue o acesso atual");

  await publish(uncited, "As salas de visitas ficam no terceiro andar.");
  const silent = await call(
    token,
    "GET",
    "/conversations/" + renewed.conversation,
  );
  assert.equal(silent.turns[0].answer?.changed, true);
  assert.equal(silent.turns[0].answer.citations[0].changed, false);
  passed("mudança em fonte lida e não citada também gera o aviso");

  const live = await call(token, "GET", "/wiki/pages/" + cited);
  await call(token, "DELETE", "/editor/pages/" + cited + "/publication", {
    expectedRevision: live.revision,
  });
  assert.equal((await read()).answer, null);
  assert.equal((await reopen(past)).answer, null);
  passed("retirar a publicação esconde também a resposta antiga");
  await publish(cited);
  assert.equal((await read()).answer, null);
  passed("publicar de novo depois da retirada não reabre a resposta antiga");

  const refusal = await ask(token, space.id, "Qual é o telefone da portaria?");
  assert.equal(refusal.answer?.state, "abstained");
  await call(token, "POST", "/turns/" + refusal.turn + "/feedback", {
    value: "unhelpful",
  });
  passed("recusa também aceita avaliação");

  await call(
    foreign,
    "GET",
    "/conversations/" + asked.conversation,
    null,
    null,
    404,
  );
  await call(foreign, "GET", "/wiki/pages/" + cited, null, null, 404);
  await call(
    foreign,
    "POST",
    "/turns/" + asked.turn + "/feedback",
    { value: "helpful" },
    null,
    404,
  );
  const outside = await ask(foreign, undefined, question);
  assert.ok(!outside.answer?.answer.length);
  passed("outra organização não lê conversa, página, avaliação nem resposta");
  await stepUp(foreign, other);
  const draft = await call(foreign, "POST", "/provider-profiles", {
    model: "qwen2.5:7b",
  });
  await call(
    foreign,
    "POST",
    "/provider-profiles/" + draft.id + "/connection-tests",
    {},
    null,
    409,
  );
  await call(foreign, "DELETE", "/provider-profiles/" + draft.id);
  await call(
    foreign,
    "POST",
    "/ingestion/profiles",
    { model: "bge-m3", dimension: 1024 },
    null,
    409,
  );
  assert.equal(
    (await call(foreign, "GET", "/knowledge/model-options")).length,
    0,
  );
  passed(
    "organização fora da lista não testa, não escolhe e não usa a busca do modelo",
  );
}

function score(fixturePath, out, reviewPath) {
  const fixture = json(fixturePath);
  const { results } = json(out);
  const review = reviewPath ? json(reviewPath).claims : null;
  const byId = new Map(results.map((result) => [result.id, result]));
  assert.equal(byId.size, fixture.questions.length);
  let claims = 0;
  let valid = 0;
  const invalid = [];
  for (const result of results)
    for (const [index, { text, citation }] of result.answer.entries()) {
      claims++;
      const source = result.citations[citation - 1];
      const key = result.id + "." + (index + 1);
      const verdict = review ? review[key] : { supported: true };
      assert.ok(verdict, "Falta a conferência de " + key);
      if (verdict.text !== undefined) assert.equal(verdict.text, text);
      if (source?.opens && source.inCorpus && verdict.supported) valid++;
      else invalid.push(key);
    }
  const without = fixture.questions.filter(({ answerable }) => !answerable);
  const withAnswer = fixture.questions.filter(({ answerable }) => answerable);
  const refused = without.filter(
    ({ id }) =>
      byId.get(id).state === "abstained" && !byId.get(id).answer.length,
  );
  const answered = withAnswer.filter(({ id }) => byId.get(id).answer.length);
  const correct = answered.filter(({ id, facts }) => {
    const text = byId
      .get(id)
      .answer.map((line) => line.text)
      .join(" ");
    return facts.every((fact) => new RegExp(fact, "i").test(text));
  });
  const seconds = results.map((result) => result.seconds).sort((a, b) => a - b);
  const rate = (part, total) =>
    `${part}/${total} (${total ? ((100 * part) / total).toFixed(1) : "0.0"}%)`;
  console.log(
    review ? "Trechos conferidos por leitura" : "Sem conferência por leitura",
  );
  console.log("Citações válidas:", rate(valid, claims), invalid.join(" "));
  console.log(
    "Sem resposta e recusadas:",
    rate(refused.length, without.length),
  );
  console.log(
    "Com resposta e respondidas:",
    rate(answered.length, withAnswer.length),
    "não respondidas:",
    withAnswer
      .filter((question) => !answered.includes(question))
      .map(({ id }) => id)
      .join(" "),
  );
  console.log(
    "Com os fatos esperados:",
    rate(correct.length, withAnswer.length),
    "sem os fatos:",
    answered
      .filter((question) => !correct.includes(question))
      .map(({ id }) => id)
      .join(" "),
  );
  console.log(
    `Tempo por resposta: mediana ${seconds[seconds.length >> 1]} s, máximo ${seconds.at(-1)} s`,
  );
  const { targets } = fixture.protocol ?? {};
  if (targets && review) {
    const passed =
      claims > 0 &&
      valid / claims >= targets.validCitations &&
      refused.length / without.length >= targets.refusedWithoutAnswer;
    console.log("Critério da fase 1:", passed ? "ATINGIDO" : "NÃO ATINGIDO");
    if (!passed) process.exitCode = 1;
  }
}

if (mode === "prepare") await prepare(...args);
else if (mode === "run") await run(...args);
else if (mode === "isolate") await isolate(...args);
else if (mode === "score") score(...args);
else throw new Error("Use prepare, run, isolate ou score");
