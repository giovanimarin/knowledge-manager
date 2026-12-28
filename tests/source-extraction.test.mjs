import assert from "node:assert/strict";
import { test } from "node:test";
import {
  joinParts,
  markdownParts,
  transcriptParts,
} from "../apps/worker/dist/ingestion/sections.js";
import { segments } from "../apps/worker/dist/ingestion/segments.js";

const cut = (parts, width) =>
  segments("Arquivo", [{ id: "a", ...joinParts(parts) }], width, 16);

test("a citation names every page its text covers", () => {
  const pages = (texts) =>
    texts.map((text, index) => ({ label: ["Página " + (index + 1)], text }));
  assert.deepEqual(cut(pages(["Um.", "", "Três."]), 200)[0].heading, [
    "Arquivo",
    "Páginas 1 a 3",
  ]);
  const long = cut(pages(["a ".repeat(60), "b ".repeat(60)]), 64);
  assert.deepEqual(long[0].heading, ["Arquivo", "Página 1"]);
  assert.deepEqual(long.at(-1).heading, ["Arquivo", "Página 2"]);
  assert.ok(long.some(({ heading }) => heading[1] === "Páginas 1 a 2"));
  for (const { heading, content } of long) {
    const both = content.includes("a") && content.includes("b");
    assert.equal(heading[1] === "Páginas 1 a 2", both, content);
  }
});

test("Markdown sections start segments and code is not a heading", () => {
  const text = `# Guia\n${"intro ".repeat(20)}\n## Instalar\n\`\`\`sh\n# comentário\n\`\`\`\n${"passo ".repeat(20)}\n## Usar\nfim`;
  const result = cut(markdownParts(text), 200);
  const install = result.find(({ content }) =>
    content.includes("# comentário"),
  );
  assert.deepEqual(install.heading, ["Arquivo", "Guia", "Instalar"]);
  assert.ok(install.content.startsWith("## Instalar"));
  assert.ok(result.every(({ heading }) => !heading.includes("comentário")));
});

test("transcripts keep the speaker and the moment, without markup", () => {
  const vtt =
    "WEBVTT\r\n\r\n1\r\n00:00:01.000 --> 00:00:03.000\r\n<v Ana>Bom dia.</v>\r\n\r\n2\r\n00:00:03.000 --> 00:00:05.000\r\n<v Ana>Vamos começar.</v>\r\n\r\n3\r\n01:02:03.000 --> 01:02:05.000\r\n<v Bruno>Aprovado.</v>";
  assert.deepEqual(transcriptParts(vtt), [
    { label: ["00:00:01"], text: "Ana: Bom dia. Vamos começar." },
    { label: ["01:02:03"], text: "Bruno: Aprovado." },
  ]);
  const srt = "1\n00:00:01,000 --> 00:00:02,000\nCarla Dias: Sim.\n";
  assert.deepEqual(transcriptParts(srt), [
    { label: ["00:00:01"], text: "Carla Dias: Sim." },
  ]);
  assert.deepEqual(cut(transcriptParts(vtt), 200)[0].heading, [
    "Arquivo",
    "00:00:01 a 01:02:03",
  ]);
});
