// Proves that files become knowledge with their origin cited, and that access
// rules hold. Receives {base,a:{token,member},b:{token},marker} as JSON. The
// session of A must have confirmed the second factor.
import assert from "node:assert/strict";
import { randomInt } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";

const { base, a, b, marker } = JSON.parse(
  readFileSync(process.argv[2], "utf8"),
);

async function call(who, method, path, { body, file, status = 200 } = {}) {
  const response = await fetch(base + "/v1" + path, {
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

// A small valid PDF with one line per page. An empty line leaves a blank page.
export function pdf(lines) {
  const objects = [
    "<</Type/Catalog/Pages 2 0 R>>",
    `<</Type/Pages/Count ${lines.length}/Kids[${lines.map((_, i) => 4 + i * 2 + " 0 R").join(" ")}]>>`,
    "<</Type/Font/Subtype/Type1/BaseFont/Helvetica/Encoding/WinAnsiEncoding>>",
  ];
  lines.forEach((line, i) => {
    const content = line ? `BT /F1 12 Tf 50 700 Td (${line}) Tj ET` : "";
    objects.push(
      `<</Type/Page/Parent 2 0 R/MediaBox[0 0 612 792]/Resources<</Font<</F1 3 0 R>>>>/Contents ${5 + i * 2} 0 R>>`,
      `<</Length ${content.length}>>stream\n${content}\nendstream`,
    );
  });
  let text = "%PDF-1.4\n";
  const offsets = objects.map((object, i) => {
    const at = text.length;
    text += `${i + 1} 0 obj\n${object}\nendobj\n`;
    return at;
  });
  const start = text.length;
  text += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((at) => String(at).padStart(10, "0") + " 00000 n \n").join("")}trailer\n<</Size ${objects.length + 1}/Root 1 0 R>>\nstartxref\n${start}\n%%EOF`;
  return Buffer.from(text, "latin1");
}

// A word of this run only, so files left by other runs do not match.
const word = Array.from({ length: 10 }, () =>
  String.fromCharCode(97 + randomInt(26)),
).join("");
const { id: space } = await call(a, "POST", "/wiki/spaces", {
  body: { title: "Fontes " + Date.now() },
});
const send = (name, file, options = {}) =>
  call(
    options.who ?? a,
    "POST",
    `/sources/files?space=${options.space ?? space}&name=${encodeURIComponent(name)}`,
    { file, status: options.status },
  );
async function settled(source) {
  for (let i = 0; i < 120; i++) {
    const result = await call(a, "GET", `/sources/${source}/documents`);
    if (result.documents.every(({ state }) => state !== "processing"))
      return result;
    await pause(500);
  }
  assert.fail("Documents still processing");
}
const search = async (who, query) =>
  (await call(who, "GET", "/search?" + new URLSearchParams({ q: query })))
    .results;

const { source } = await send(
  "manual.pdf",
  pdf([
    "O prazo de devolucao do cracha verde-limao termina em 19 dias.",
    "",
    `A senha do cofre ${word} troca a cada 47 dias.`,
  ]),
);
await send(
  "reuniao.vtt",
  Buffer.from(
    "WEBVTT\n\n00:00:01.000 --> 00:00:04.000\n<v Ana>Bom dia a todos.\n\n00:12:30.000 --> 00:12:36.000\n<v Bruno>O fornecedor de papel reciclado sera a cooperativa Tamandua.\n",
  ),
);
await send("infectado.txt", Buffer.from(marker));
await send("em-branco.pdf", pdf(["", ""]));
let state = await settled(source);
const named = (name) => state.documents.find(({ key }) => key === name);
assert.equal(named("manual.pdf").state, "ready");
assert.equal(named("manual.pdf").unreadPages, 1);
assert.equal(named("reuniao.vtt").state, "ready");
assert.deepEqual(
  [named("infectado.txt").state, named("infectado.txt").error],
  ["blocked", "infected"],
);
assert.deepEqual(
  [named("em-branco.pdf").state, named("em-branco.pdf").error],
  ["error", "no_text"],
);
assert.equal(state.source.state, "attention");
console.log("envio: pronto, bloqueado e sem texto");

const manual = named("manual.pdf").id;
const lilac = (await search(a, "senha do cofre " + word))[0];
assert.equal(lilac.pageId, manual);
assert.equal(lilac.origin.provider, "upload");
assert.deepEqual(lilac.section, ["manual.pdf", "Páginas 1 a 3"]);
const meeting = (await search(a, "fornecedor papel reciclado cooperativa"))[0];
assert.match(meeting.excerpt, /Bruno: .*Tamandua/);
console.log("busca: página do PDF e fala da reunião");

// The source is not a wiki page anywhere.
await call(a, "GET", "/wiki/pages/" + manual, { status: 404 });
await call(a, "GET", "/editor/pages/" + manual, { status: 404 });
assert.ok(
  !JSON.stringify(await call(a, "GET", "/wiki/pages?space=" + space)).includes(
    manual,
  ),
);

// Another organization sees nothing, even with the identifiers.
await call(b, "GET", `/sources/${source}/documents`, { status: 404 });
await call(b, "GET", `/sources/documents/${manual}/file`, { status: 404 });
await call(b, "DELETE", `/sources/${source}/documents?key=manual.pdf`, {
  status: 404,
});
await send("invasor.txt", Buffer.from("x"), { who: b, status: 404 });
assert.ok(
  !(await call(b, "GET", "/sources")).sources.some(({ id }) => id === source),
);
assert.equal((await search(b, "senha do cofre " + word)).length, 0);
console.log("isolamento: outra organização não vê nem altera");

// Wrong content, unknown types and strange names stop at the door.
await send("falso.pdf", Buffer.from("texto"), { status: 400 });
await send("programa.exe", Buffer.from("MZ"), { status: 400 });
await send("../fora.txt", Buffer.from("x"), { status: 400 });

const original = await call(a, "GET", `/sources/documents/${manual}/file`);
assert.equal(original.filename, "manual.pdf");
assert.ok(Buffer.from(original.data, "base64").includes(word));

// A rule on one document counts even for someone who runs the whole space.
const role = await call(a, "POST", "/roles", {
  body: { name: "Restrição " + word, actions: ["content.read"] },
});
const rule = await call(a, "POST", "/grants", {
  body: {
    memberId: a.member,
    roleId: role.id,
    resourceId: manual,
    effect: "deny",
  },
});
const visible = await call(a, "GET", `/sources/${source}/documents`);
assert.ok(!visible.documents.some(({ id }) => id === manual));
assert.equal(visible.source.files, 3);
await call(a, "GET", `/sources/documents/${manual}/file`, { status: 404 });
await send("manual.pdf", pdf(["Troca indevida."]), { status: 404 });
await call(a, "DELETE", `/sources/${source}/documents?key=manual.pdf`, {
  status: 404,
});
assert.ok(
  !(await search(a, "senha do cofre " + word)).some(
    ({ pageId }) => pageId === manual,
  ),
);
await call(a, "DELETE", "/grants/" + rule.id);
console.log("restrição do documento vale para ler, trocar e excluir");

// The restriction belongs to the file: it survives an exclusion followed by a
// new sending, with the same name or with another one.
const secret = Buffer.from(`O apelido do projeto ${word} e Jacaranda.`);
const silence = await call(a, "POST", "/roles", {
  body: { name: "Fora da busca " + word, actions: ["knowledge.query"] },
});
const answers = async () =>
  (await search(a, "apelido do projeto " + word)).filter(({ excerpt }) =>
    excerpt.includes("Jacaranda"),
  ).length;
await send("restrito.txt", secret);
await settled(source);
assert.equal(await answers(), 1);
const restricted = (
  await call(a, "GET", `/sources/${source}/documents`)
).documents.find(({ title }) => title === "restrito.txt");
await call(a, "POST", "/grants", {
  body: {
    memberId: a.member,
    roleId: silence.id,
    resourceId: restricted.id,
    effect: "deny",
  },
});
assert.equal(await answers(), 0);
await call(a, "DELETE", `/sources/${source}/documents?key=restrito.txt`);
await send("restrito.txt", secret);
await send("restrito-renomeado.txt", secret);
await settled(source);
assert.equal(await answers(), 0);
for (const name of ["restrito.txt", "restrito-renomeado.txt"])
  await call(a, "DELETE", `/sources/${source}/documents?key=${name}`);
// Changing and removing the renamed copy does not free the original.
await send("copia.txt", secret);
await settled(source);
await send("copia.txt", Buffer.from("Outro texto."));
await settled(source);
await call(a, "DELETE", `/sources/${source}/documents?key=copia.txt`);
await send("restrito.txt", secret);
await settled(source);
assert.equal(await answers(), 0);
await call(a, "DELETE", `/sources/${source}/documents?key=restrito.txt`);
console.log("restrição acompanha o arquivo que volta");

// The same name is a new version. The earlier text leaves the search.
await send(
  "manual.pdf",
  pdf([`A senha do cofre ${word} troca a cada 88 dias.`]),
);
state = await settled(source);
assert.equal(named("manual.pdf").id, manual);
const renewed = await search(a, "senha do cofre " + word);
assert.match(renewed[0].excerpt, /88 dias/);
assert.ok(
  !renewed.some(
    ({ excerpt }) => excerpt.includes(word) && excerpt.includes("47 dias"),
  ),
);
console.log("nova versão substitui a anterior na busca");

await call(a, "DELETE", `/sources/${source}/documents?key=manual.pdf`);
await call(a, "GET", `/sources/documents/${manual}/file`, { status: 404 });
assert.ok(
  !(await search(a, "senha do cofre " + word)).some(
    ({ pageId }) => pageId === manual,
  ),
);
for (const name of ["reuniao.vtt", "infectado.txt", "em-branco.pdf"])
  await call(a, "DELETE", `/sources/${source}/documents?key=${name}`);
assert.equal(
  (await call(a, "GET", `/sources/${source}/documents`)).documents.length,
  0,
);
console.log("exclusão remove o arquivo e o texto");

// The space takes its sources to the trash and erases them with it.
await call(a, "DELETE", "/wiki/spaces/" + space);
await call(a, "GET", `/sources/${source}/documents`, { status: 404 });
await call(a, "POST", `/wiki/trash/${space}/purge`, {
  body: { kind: "space", confirm: space },
});
console.log("excluir o espaço leva as fontes junto");
