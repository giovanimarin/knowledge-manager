// A stand-in for Ollama in disposable tests. It answers by comparing words, so
// the evaluation of the product passes without a graphics card.
//   node scripts/fake-ollama.mjs PORT
// POST /test {stopped, delay} changes how it behaves. GET /test tells what it
// received. The model "reprovado" never finds an answer.
import { createServer } from "node:http";

const names = ["primeiro:1b", "segundo:1b", "reprovado:1b", "bge-m3:latest"];
const words = (text) =>
  new Set(
    text
      .normalize("NFD")
      .replace(/\p{M}/gu, "")
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter((word) => word.length > 3)
      .map((word) => word.slice(0, 4)),
  );
const common = (first, second) => {
  const others = words(second);
  return [...words(first)].filter((word) => others.has(word)).length;
};

function vector(text) {
  const values = new Array(1024).fill(0);
  for (const word of words(text)) {
    let place = 7;
    for (const letter of word)
      place = (place * 31 + letter.codePointAt(0)) % 1024;
    values[place]++;
  }
  const length = Math.hypot(...values);
  if (!length) values[0] = 1;
  return values.map((value) => value / (length || 1));
}

function answer({ model, system, prompt }) {
  if (system.startsWith("Você lê um trecho"))
    return { asked: "a", given: "b", same: true };
  if (system.startsWith("Você confere")) return { says: "a", supported: true };
  if (system.startsWith("Você compara duas perguntas"))
    return { a: "a", b: "b", relation: "respostas diferentes" };
  if (system.startsWith("Você compara duas informações"))
    return { a: "a", b: "b", relation: "igual" };
  const question = prompt.split("Pergunta: ").at(-1);
  const excerpts = [
    ...prompt.matchAll(/<trecho numero="(\d+)"[^>]*>\n([\s\S]*?)\n<\/trecho>/g),
  ];
  const best = excerpts
    .flatMap(([, number, text]) =>
      text
        .split(/(?<=\.)\s+/)
        .map((quote) => ({ number, quote, score: common(question, quote) })),
    )
    .sort((a, b) => b.score - a.score)[0];
  return {
    statements:
      best?.score && !model.startsWith("reprovado")
        ? [{ source: Number(best.number), quote: best.quote, text: best.quote }]
        : [],
  };
}

const behavior = { stopped: false, delay: 0 };
const received = { generate: 0, embed: 0 };
createServer(async (request, response) => {
  let text = "";
  for await (const part of request) text += part;
  const reply = (value) => {
    response.writeHead(200, { "Content-Type": "application/json" });
    response.end(JSON.stringify(value));
  };
  if (request.url === "/test") {
    if (request.method === "POST") Object.assign(behavior, JSON.parse(text));
    return reply(received);
  }
  if (behavior.stopped) return request.socket.destroy();
  if (request.url === "/api/tags")
    return reply({ models: names.map((name) => ({ name })) });
  const body = JSON.parse(text);
  if (request.url === "/api/embed") {
    received.embed++;
    return reply({ embeddings: [vector(body.input)] });
  }
  received.generate++;
  if (behavior.delay)
    await new Promise((resolve) => setTimeout(resolve, behavior.delay));
  reply({
    response: JSON.stringify(answer(body)),
    prompt_eval_count: 10,
    eval_count: 10,
  });
}).listen(Number(process.argv[2]), "127.0.0.1");
