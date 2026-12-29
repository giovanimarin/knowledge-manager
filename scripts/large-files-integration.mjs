// Proves that a file of any size arrives in parts, is prepared in the
// background with visible progress and that nobody else can touch it. Receives
// the same state file as sources-integration.mjs.
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { setTimeout as pause } from "node:timers/promises";
import { manyPages } from "./sample-files.mjs";

const { zipSync } = createRequire(
  new URL("../apps/api/package.json", import.meta.url),
)("fflate");
const { base, a, b, marker } = JSON.parse(
  readFileSync(process.argv[2], "utf8"),
);
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function call(who, method, path, { body, file, status = 200 } = {}) {
  const response = await fetch(base + "/v1/" + path, {
    method,
    headers: {
      Authorization: "Bearer " + who.token,
      ...(file
        ? { "Content-Type": "application/octet-stream" }
        : body
          ? { "Content-Type": "application/json" }
          : {}),
    },
    ...(file ? { body: file } : body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(30000),
  });
  assert.equal(response.status, status, method + " " + path);
  return response.json();
}
const { id: space } = await call(a, "POST", "wiki/spaces", {
  body: { title: "Arquivos grandes " + Date.now() },
});
const begin = (name, bytes, { who = a, modified = 1, status } = {}) =>
  call(who, "POST", "sources/uploads", {
    body: { space, name, size: bytes.length, modified },
    status,
  });
const step = 4 * 1024 * 1024;
const part = (id, bytes, at, options = {}) =>
  call(options.who ?? a, "POST", `sources/uploads/${id}/parts?at=${at}`, {
    file: bytes.subarray(at, at + step),
    status: options.status,
  });
const complete = (id, options = {}) =>
  call(options.who ?? a, "POST", `sources/uploads/${id}/completion`, {
    body: {},
    status: options.status,
  });
async function send(name, bytes, modified) {
  const upload = await begin(name, bytes, { modified });
  for (let at = upload.received; at < bytes.length;)
    at = (await part(upload.id, bytes, at)).received;
  return complete(upload.id);
}
const seen = new Map();
async function settled(source, name) {
  for (let i = 0; i < 400; i++) {
    const { documents } = await call(a, "GET", `sources/${source}/documents`);
    const file = documents.find(({ key }) => key === name);
    for (const { name: stage } of file.stages) seen.set(stage, true);
    if (file.state !== "processing") return file;
    await pause(300);
  }
  assert.fail(name + " still processing");
}
const search = async (who, q) =>
  (await call(who, "GET", "search?" + new URLSearchParams({ q }))).results;

const word = "zimbro" + Date.now().toString(36);
const pages = 160;
const book = manyPages(
  pages,
  (page) =>
    page === 90
      ? ""
      : `Pagina ${page} do livro. ` +
        (page === pages ? `O codigo ${word} abre o portao norte.` : ""),
  180000,
);
const started = Date.now();
let upload = await begin("livro.pdf", book);
assert.equal(upload.received, 0);
assert.equal((await part(upload.id, book, 0)).received, step);
await part(upload.id, book, 0, { status: 409 });
await part(upload.id, book, step * 2, { status: 409 });
await complete(upload.id, { status: 409 });
// Another organization does not reach the sending, even with its identifier.
await part(upload.id, book, step, { who: b, status: 404 });
await complete(upload.id, { who: b, status: 404 });
await call(b, "DELETE", "sources/uploads/" + upload.id, { status: 404 });
await begin("livro.pdf", book, { who: b, status: 404 });
assert.deepEqual((await call(b, "GET", "sources/uploads")).uploads, []);
const pending = (await call(a, "GET", "sources/uploads")).uploads.find(
  ({ id }) => id === upload.id,
);
assert.deepEqual([pending.received, pending.size], [step, book.length]);
console.log("envio em partes: ordem conferida e isolado por organização");

// The same file continues. Another content under the same name starts again.
const again = await begin("livro.pdf", book);
assert.deepEqual([again.id, again.received], [upload.id, step]);
const other = await begin("livro.pdf", book, { modified: 2 });
assert.notEqual(other.id, upload.id);
assert.equal(other.received, 0);
await part(upload.id, book, step, { status: 404 });
const { source } = await send("livro.pdf", book, 2);
console.log(
  `recebido: ${(book.length / 1024 / 1024).toFixed(0)} MB em ${Date.now() - started} ms`,
);
let file = await settled(source, "livro.pdf");
assert.equal(file.state, "ready");
assert.equal(file.unreadPages, 1);
assert.equal(file.size, book.length);
assert.deepEqual(file.stages.map(({ name }) => name).sort(), [
  "check",
  "meaning",
  "read",
  "receive",
  "split",
]);
assert.ok(file.stages.every(({ finishedAt }) => finishedAt));
assert.equal(file.stages.find(({ name }) => name === "read").done, pages);
const [found] = await search(a, `codigo ${word} portao norte`);
assert.equal(found.pageId, file.id);
assert.match(found.section[1], new RegExp(`${pages}$`));
assert.equal(
  (await search(b, `codigo ${word} portao norte`)).filter(({ excerpt }) =>
    excerpt.includes(word),
  ).length,
  0,
);
console.log(
  `disponível em ${((Date.now() - started) / 1000).toFixed(0)} s, com a página citada`,
);

const chunks = [];
for (let at = 0, version = ""; at !== null;) {
  const answer = await call(
    a,
    "GET",
    `sources/documents/${file.id}/file?at=${at}${version && "&version=" + version}`,
  );
  chunks.push(Buffer.from(answer.data, "base64"));
  at = answer.next;
  version = answer.version;
}
assert.ok(chunks.length > 1);
assert.equal(digest(Buffer.concat(chunks)), digest(book));
await call(b, "GET", `sources/documents/${file.id}/file?at=0`, { status: 404 });
// Each part reveals content, so each one is on record.
const opened = async () =>
  JSON.stringify(await call(a, "GET", "audit-events"))
    .split("{")
    .filter(
      (event) => event.includes("sources.file.open") && event.includes(file.id),
    ).length;
const records = await opened();
assert.equal(records, chunks.length);
await call(a, "GET", `sources/documents/${file.id}/file?at=1`);
assert.equal(await opened(), records + 1);
console.log("original baixado em partes, igual ao enviado");

// Sending the same content again changes nothing.
const history = () => call(a, "GET", `sources/${source}/documents`);
const before = file.stages;
await send("livro.pdf", book, 3);
file = await settled(source, "livro.pdf");
assert.equal(file.state, "ready");
assert.deepEqual(file.stages, before);
console.log("o mesmo conteúdo não vira versão nova");

// The scanner reads the whole file, and a wrong type stops at the first part.
const text = Buffer.from("Linha comum do relatorio.\n".repeat(400000));
await send(
  "infectado.docx",
  Buffer.from(
    zipSync(
      {
        "word/document.xml": Buffer.from(
          '<w xmlns="x"><p><t>Texto comum.</t></p></w>',
        ),
        "word/media/foto.bin": randomBytes(12 * 1024 * 1024),
        "word/embeddings/anexo.txt": Buffer.from(marker),
      },
      { level: 0 },
    ),
  ),
);
file = await settled(source, "infectado.docx");
assert.deepEqual([file.state, file.error], ["blocked", "infected"]);
upload = await begin("falso.pdf", text);
await part(upload.id, text, 0, { status: 400 });
await call(a, "DELETE", "sources/uploads/" + upload.id);
await part(upload.id, text, 0, { status: 404 });
assert.ok(
  !(await call(a, "GET", "sources/uploads")).uploads.some(
    ({ id }) => id === upload.id,
  ),
);
await begin("programa.exe", text, { status: 400 });
await begin("enorme.txt", { length: 2 ** 52 }, { status: 429 });
console.log(
  "ameaça no fim do arquivo, tipo errado, cancelamento e disco cheio",
);

// Losing the permission in the middle stops the sending.
const rule = async (name, action, resource) => {
  const role = await call(a, "POST", "roles", {
    body: { name: `${name} ${word}`, actions: [action] },
  });
  return call(a, "POST", "grants", {
    body: {
      memberId: a.member,
      roleId: role.id,
      resourceId: resource,
      effect: "deny",
    },
  });
};
upload = await begin("meio.txt", text);
await part(upload.id, text, 0);
const stopped = await rule("Sem publicar", "content.publish", space);
await part(upload.id, text, step, { status: 404 });
await complete(upload.id, { status: 404 });
await call(a, "DELETE", "grants/" + stopped.id);
await part(upload.id, text, step);
await call(a, "DELETE", "sources/uploads/" + upload.id);
console.log("perder a permissão no meio interrompe o envio");

// A restriction follows the content, even when a copy with the same name is
// erased before anyone reads it.
const secret = Buffer.from(`O apelido do projeto ${word} e Jacaranda.`);
const answers = async () =>
  (await search(a, `apelido do projeto ${word}`)).filter(({ excerpt }) =>
    excerpt.includes("Jacaranda"),
  ).length;
const erase = (name) =>
  call(a, "DELETE", `sources/${source}/documents?key=${name}`);
await send("restrito.txt", secret);
file = await settled(source, "restrito.txt");
assert.equal(await answers(), 1);
await rule("Fora da busca", "knowledge.query", file.id);
assert.equal(await answers(), 0);
await erase("restrito.txt");
await send("restrito.txt", secret);
assert.equal(
  (await history()).documents.find(({ key }) => key === "restrito.txt").state,
  "processing",
);
await erase("restrito.txt");
await send("copia.txt", secret);
file = await settled(source, "copia.txt");
assert.equal(file.state, "ready");
assert.equal(await answers(), 0);
await erase("copia.txt");
console.log("restrição segue o conteúdo de um envio apagado antes da leitura");

// A version replaced while it is prepared does not hold the next one.
await send(
  "troca.txt",
  Buffer.from(
    Array.from(
      { length: 900 },
      (_, line) => `Item ${line} do inventario ${word}, sala ${line * 7}.`,
    ).join("\n\n"),
  ),
);
for (let i = 0; i < 200; i++) {
  const { documents } = await history();
  if (documents.find(({ key }) => key === "troca.txt").available) break;
  await pause(200);
}
await send("troca.txt", Buffer.from(`Inventario ${word} encerrado.`));
file = await settled(source, "troca.txt");
assert.equal(file.state, "ready");
assert.ok(file.stages.every(({ finishedAt }) => finishedAt));
assert.equal(file.size, Buffer.byteLength(`Inventario ${word} encerrado.`));
console.log("trocar o arquivo durante o preparo termina na versão nova");

for (const name of ["livro.pdf", "infectado.docx", "troca.txt"])
  await call(
    a,
    "DELETE",
    `sources/${source}/documents?key=${encodeURIComponent(name)}`,
  );
assert.equal((await history()).documents.length, 0);
assert.equal(
  (await search(a, `codigo ${word} portao norte`)).filter(({ excerpt }) =>
    excerpt.includes(word),
  ).length,
  0,
);
await call(a, "DELETE", "wiki/spaces/" + space);
await call(a, "POST", `wiki/trash/${space}/purge`, {
  body: { kind: "space", confirm: space },
});
assert.deepEqual([...seen.keys()].length, 5);
console.log("exclusão remove o arquivo, o texto e o andamento");
