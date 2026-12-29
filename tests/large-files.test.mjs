import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import {
  diskHasRoom,
  putPart,
  putStream,
  readPart,
  scanAttachment,
  scanFile,
  scanWindows,
  sourceFileProblem,
} from "../packages/foundation/dist/index.js";
import { readPieces, readSlices } from "../apps/worker/dist/ingestion/read.js";
import { sliceSegments } from "../apps/worker/dist/ingestion/readings.js";
import { gateway } from "../scripts/source-gateway.mjs";
import { manyPages } from "../scripts/sample-files.mjs";
import { scanPackage } from "../apps/worker/dist/sources/package.js";

const { zipSync, strToU8 } = createRequire(
  new URL("../apps/api/package.json", import.meta.url),
)("fflate");
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");

async function directory(t) {
  const path = await mkdtemp(join(tmpdir(), "km-large-"));
  t.after(() => rm(path, { recursive: true, force: true }));
  return path;
}
async function collect(iterable) {
  const list = [];
  for await (const item of iterable) list.push(item);
  return list;
}

// Answers like the scanner: finds a mark, or gives up when told to.
async function scanner(t, answer) {
  const path = join(await directory(t), "clamd.sock");
  const sizes = [];
  const server = createServer((socket) => {
    let data = Buffer.alloc(0);
    socket.on("error", () => {});
    socket.on("data", (part) => {
      data = Buffer.concat([data, part]);
      const content = [];
      for (let at = 10; at + 4 <= data.length;) {
        const length = data.readUInt32BE(at);
        if (!length) {
          const whole = Buffer.concat(content);
          sizes.push(whole.length);
          socket.end(`stream: ${answer(whole)}\0`);
          return;
        }
        content.push(data.subarray(at + 4, at + 4 + length));
        at += 4 + length;
      }
    });
  });
  server.listen(path);
  await once(server, "listening");
  t.after(() => server.close());
  return { path, sizes };
}

test("windows cover the whole file and share their borders", () => {
  assert.deepEqual(scanWindows(10, 100, 10), [{ start: 0, end: 10 }]);
  const list = scanWindows(250, 100, 10);
  assert.equal(list[0].start, 0);
  assert.equal(list.at(-1).end, 250);
  for (let i = 1; i < list.length; i++)
    assert.equal(list[i - 1].end - list[i].start, 10);
});

test("a large file is checked whole, even where two windows meet", async (t) => {
  const mark = Buffer.from("AMEACA-DE-TESTE");
  const { path, sizes } = await scanner(t, (bytes) =>
    bytes.includes(mark) ? "Teste FOUND" : "OK",
  );
  const file = join(await directory(t), "a.bin");
  const bytes = randomBytes(5 * 1024 * 1024);
  await writeFile(file, bytes);
  const width = 2 * 1024 * 1024;
  const seen = [];
  const clean = await scanFile(
    file,
    bytes.length,
    (done) => seen.push(done),
    path,
    width,
  );
  assert.deepEqual(clean, { result: "clean", sha256: digest(bytes) });
  assert.ok(sizes.length > 2);
  assert.equal(seen.at(-1), bytes.length);
  mark.copy(bytes, width - 7);
  await writeFile(file, bytes);
  const found = await scanFile(file, bytes.length, undefined, path, width);
  assert.equal(found.result, "rejected");
});

test("each window of a large PDF is recognized as a PDF", async (t) => {
  const starts = [];
  const { path } = await scanner(t, (bytes) => {
    starts.push(bytes.subarray(0, 5).toString("latin1"));
    return "OK";
  });
  const file = join(await directory(t), "a.pdf");
  const bytes = Buffer.concat([
    Buffer.from("%PDF-1.4\n"),
    randomBytes(5 * 1024 * 1024),
  ]);
  await writeFile(file, bytes);
  const checked = await scanFile(
    file,
    bytes.length,
    undefined,
    path,
    2 * 1024 * 1024,
  );
  assert.deepEqual(checked, { result: "clean", sha256: digest(bytes) });
  assert.ok(starts.length > 2);
  assert.ok(starts.every((start) => start === "%PDF-"));
});

test("every part of a large package is examined, or it is not clean", async (t) => {
  const mark = Buffer.from("AMEACA-DE-TESTE".repeat(20));
  const { path } = await scanner(t, (bytes) =>
    bytes.includes(mark) ? "Teste FOUND" : "OK",
  );
  const file = join(await directory(t), "a.docx");
  const check = async (parts, width) => {
    const bytes = Buffer.from(zipSync(parts));
    await writeFile(file, bytes);
    return scanPackage(file, bytes.length, undefined, path, width);
  };
  const honest = {
    "word/document.xml": strToU8("<w/>"),
    "word/media/a.bin": randomBytes(200000),
  };
  assert.equal(await check(honest), "clean");
  assert.equal(await check({ ...honest, "word/z.bin": mark }), "rejected");
  // A part larger than what the scanner opens, or one that grows too much.
  assert.equal(await check(honest, 100000), "unverified");
  assert.equal(
    await check({ ...honest, "word/z.bin": new Uint8Array(9000000) }),
    "unverified",
  );
  // Someone erased the file, or the service is stopping.
  const bytes = Buffer.from(zipSync(honest));
  await writeFile(file, bytes);
  assert.equal(
    await scanPackage(file, bytes.length, () => false, path),
    "pending",
  );
  // A part that declares nothing and still carries content.
  const hidden = Buffer.from(zipSync({ "a.bin": mark }));
  hidden.writeUInt32LE(0, hidden.lastIndexOf(Buffer.from("PK\x01\x02")) + 24);
  await writeFile(file, hidden);
  assert.equal(
    await scanPackage(file, hidden.length, undefined, path),
    "unverified",
  );
  await writeFile(file, "PK");
  assert.equal(await scanPackage(file, 2, undefined, path), "unverified");
});

test("a file the scanner gave up on is neither clean nor infected", async (t) => {
  const { path } = await scanner(
    t,
    () => "Heuristics.Limits.Exceeded.MaxFiles FOUND",
  );
  const file = join(await directory(t), "a.bin");
  await writeFile(file, "x");
  assert.equal((await scanFile(file, 1, undefined, path)).result, "unverified");
  assert.equal(await scanAttachment(Buffer.from("x"), path), "rejected");
  assert.equal(
    (await scanFile(file, 1, undefined, path + ".none")).result,
    "pending",
  );
});

test("parts are stored in order and content can arrive as a stream", async (t) => {
  process.env.STORAGE_PATH = await directory(t);
  const tenant = randomUUID();
  const key = randomUUID();
  assert.equal(await putPart(tenant, key, 0, Buffer.from("abc")), true);
  assert.equal(await putPart(tenant, key, 3, Buffer.from("def")), true);
  // Repeating a part changes nothing. Skipping one is refused.
  assert.equal(await putPart(tenant, key, 3, Buffer.from("def")), true);
  assert.equal(await putPart(tenant, key, 9, Buffer.from("x")), false);
  assert.equal(await putPart(tenant, randomUUID(), 5, Buffer.from("x")), false);
  assert.equal((await readPart(tenant, key, 2, 3)).toString(), "cde");
  assert.equal((await readPart(tenant, key, 4, 100)).toString(), "ef");
  const other = randomUUID();
  const kept = await putStream(
    tenant,
    other,
    [Buffer.from("ab"), Buffer.from("c")],
    async () => {},
  );
  assert.deepEqual(kept, { size: 3, sha256: digest("abc") });
  const broken = randomUUID();
  await assert.rejects(
    putStream(tenant, broken, [Buffer.from("ab")], async () => {
      throw new Error("sem espaço");
    }),
  );
  await assert.rejects(readPart(tenant, broken, 0, 1), { code: "ENOENT" });
});

test("the disk keeps room for the database", () => {
  const gb = 1024 ** 3;
  assert.ok(diskHasRoom(90 * gb, 500 * gb, 80 * gb));
  assert.ok(!diskHasRoom(90 * gb, 500 * gb, 86 * gb));
});

test("a long text is cut in slices without losing or splitting anything", async (t) => {
  const path = join(await directory(t), "a.txt");
  const lines = Array.from(
    { length: 60000 },
    (_, i) => `Linha ${i}: ação, coração e 😀 no fim.`,
  );
  await writeFile(path, lines.join("\n"));
  const slices = await collect(readSlices("txt", { path }));
  assert.ok(slices.length > 5);
  assert.ok(slices.every(({ content }) => content.length <= 210000));
  assert.deepEqual(
    slices.flatMap(({ content }) => content.split("\n")).filter(Boolean),
    lines,
  );
  assert.equal(slices.at(-1).done, slices.at(-1).total);
  // One line that never ends is still cut, and never inside a character.
  await writeFile(path, "😀".repeat(900000));
  const wide = await collect(readSlices("txt", { path }));
  assert.equal(
    wide
      .map(({ content }) => content)
      .join("")
      .replaceAll("\n", "").length,
    1800000,
  );
  assert.ok(wide.every(({ content }) => content.isWellFormed()));
});

test("a section keeps its name in the slices where it continues", async () => {
  const body = "Um parágrafo sobre o mesmo assunto.\n".repeat(12000);
  const slices = await collect(
    readSlices("md", {
      bytes: Buffer.from(
        `# Manual\n\n## Férias\n\n${body}\n## Viagens\n\nFim.\n`,
      ),
    }),
  );
  assert.ok(slices.length > 1);
  assert.deepEqual(slices[1].marks[0].label, ["Manual", "Férias"]);
  assert.equal(slices[1].marks[0].at, 0);
  assert.deepEqual(slices.at(-1).marks.at(-1).label, ["Manual", "Viagens"]);
});

test("a transcript is not cut inside a speech", async () => {
  const cues = Array.from({ length: 30000 }, (_, i) => {
    const at = new Date(i * 1000).toISOString().slice(11, 23);
    return `${at} --> ${at}\nPessoa ${i % 2 ? "Um" : "Dois"}: fala número ${i} da reunião.`;
  });
  const slices = await collect(
    readSlices("vtt", { bytes: Buffer.from("WEBVTT\n\n" + cues.join("\n\n")) }),
  );
  const text = slices.map(({ content }) => content).join("\n");
  assert.equal(text.match(/fala número \d+ da reunião\./g).length, 30000);
});

test("a PDF is read in blocks of pages and continues from the middle", async (t) => {
  const path = join(await directory(t), "a.pdf");
  await writeFile(
    path,
    manyPages(120, (page) => (page === 77 ? "" : `Texto da pagina ${page}.`)),
  );
  const slices = await collect(readSlices("pdf", { path }));
  const labels = (list) =>
    list.flatMap(({ marks }) => marks.map(({ label }) => label[0]));
  assert.equal(labels(slices).length, 119);
  assert.equal(
    slices.reduce((sum, { unread }) => sum + unread, 0),
    1,
  );
  const points = slices
    .map(({ position }) => position)
    .filter((at) => at !== null);
  assert.deepEqual(points, [50, 100, 120]);
  const rest = await collect(readSlices("pdf", { path }, 50));
  assert.deepEqual(labels(rest), labels(slices).slice(50));
  assert.match(rest[0].content, /^Texto da pagina 51\./);
  await assert.rejects(
    collect(readPieces("pdf", { bytes: Buffer.from("%PDF-quebrado") })),
    { code: "unreadable" },
  );
});

test("Office files are read in parts, and one made to exhaust the server is refused", async () => {
  const cell = (row) =>
    `<row><c t="s"><v>${row % 3}</v></c><c><v>${row}</v></c></row>`;
  const sheet = (rows) =>
    `<worksheet xmlns="x"><sheetData>${Array.from({ length: rows }, (_, i) => cell(i)).join("")}</sheetData></worksheet>`;
  const strings =
    '<sst xmlns="x"><si><t>azul</t></si><si><t>verde</t></si><si><t>roxo</t></si></sst>';
  const book = Buffer.from(
    zipSync({
      "xl/sharedStrings.xml": strToU8(strings),
      "xl/worksheets/sheet1.xml": strToU8(sheet(80000)),
      "xl/worksheets/sheet2.xml": strToU8(sheet(2)),
    }),
  );
  const rows = (await collect(readSlices("xlsx", { bytes: book })))
    .flatMap(({ content }) => content.split("\n"))
    .filter(Boolean);
  assert.equal(rows.length, 80002);
  assert.equal(
    rows[79999],
    "azul | 79999".replace("azul", ["azul", "verde", "roxo"][79999 % 3]),
  );
  const bomb = Buffer.from(
    zipSync({ "word/document.xml": new Uint8Array(80 * 1024 * 1024) }),
  );
  await assert.rejects(collect(readPieces("docx", { bytes: bomb })), {
    code: "unreadable",
  });
  // Few bytes that repeat one long text many times.
  const repeated = Buffer.from(
    zipSync({
      "xl/sharedStrings.xml": strToU8(
        `<sst xmlns="x"><si><t>${"a".repeat(100000)}</t></si></sst>`,
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<worksheet xmlns="x"><row>${'<c t="s"><v>0</v></c>'.repeat(5000)}</row></worksheet>`,
      ),
      "xl/media.bin": randomBytes(200000),
    }),
  );
  await assert.rejects(collect(readPieces("xlsx", { bytes: repeated })), {
    code: "too_large",
  });
  // Text outside a cell is not kept.
  const loose = Buffer.from(
    zipSync({
      "xl/worksheets/sheet1.xml": strToU8(
        '<worksheet xmlns="x"><row><v>solto</v></row><row><c><v>1</v></c></row></worksheet>',
      ),
    }),
  );
  const [kept] = await collect(readSlices("xlsx", { bytes: loose }));
  assert.equal(kept.content.trim(), "1");
  const nested = Buffer.from(
    zipSync({
      "xl/worksheets/sheet1.xml": strToU8(
        '<worksheet xmlns="x"><row><c><v>1<row></row></v></c></row></worksheet>',
      ),
    }),
  );
  await assert.rejects(collect(readPieces("xlsx", { bytes: nested })), {
    code: "unreadable",
  });
  // One row that never ends, longer than what is kept between two stretches.
  const endless = Buffer.from(
    zipSync({
      "xl/sharedStrings.xml": strToU8(
        `<sst xmlns="x"><si><t>${"a".repeat(3000)}</t></si></sst>`,
      ),
      "xl/worksheets/sheet1.xml": strToU8(
        `<worksheet xmlns="x"><row>${'<c t="s"><v>0</v></c>'.repeat(23000)}${"<c><v>1</v></c>".repeat(300000)}</row></worksheet>`,
      ),
      "xl/media.bin": randomBytes(400000),
    }),
  );
  await assert.rejects(collect(readPieces("xlsx", { bytes: endless })), {
    code: "too_large",
  });
  const typed = Buffer.from(
    zipSync({
      "word/document.xml": strToU8(
        '<!DOCTYPE a [<!ENTITY b "c">]><w xmlns="x"><p><t>&b;</t></p></w>',
      ),
    }),
  );
  await assert.rejects(collect(readPieces("docx", { bytes: typed })), {
    code: "unreadable",
  });
});

test("binary content disguised as text is refused in any place", async () => {
  const bytes = Buffer.from("texto\n".repeat(400000));
  bytes[2000000] = 0;
  assert.equal(sourceFileProblem("a.txt", bytes.subarray(0, 65536)), null);
  await assert.rejects(collect(readPieces("txt", { bytes })), {
    code: "unreadable",
  });
});

test("excerpts of a slice know their place in the whole file", () => {
  const id = randomUUID();
  const text = "Uma frase comum do documento. ".repeat(60);
  const slice = (base) =>
    sliceSegments("Manual", "a.pdf", {
      base,
      block: { id, text, marks: [{ at: 0, label: ["Página 9"] }] },
    });
  const [first, later] = [slice(0), slice(5000)];
  assert.deepEqual(
    later.map(({ start, end }) => [start - 5000, end - 5000]),
    first.map(({ start, end }) => [start, end]),
  );
  assert.equal(
    new Set([...first, ...later].map(({ id }) => id)).size,
    first.length * 2,
  );
  assert.deepEqual(later[0].heading, ["Manual", "Página 9"]);
});

test("the gateway lets a large file through and still limits lists", async (t) => {
  const megabyte = Buffer.alloc(1024 * 1024, 97);
  const server = gateway(undefined, async () => {
    let left = 40;
    return new Response(
      new ReadableStream({
        pull(controller) {
          if (left--) controller.enqueue(megabyte);
          else controller.close();
        },
      }),
    );
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.close();
    server.closeAllConnections();
  });
  const size = async (path) => {
    const response = await fetch(
      `http://127.0.0.1:${server.address().port}${path}`,
    );
    let total = 0;
    for await (const part of response.body) total += part.length;
    return total;
  };
  assert.equal(
    await size("/gcs/storage/v1/b/balde/o/a.pdf?alt=media"),
    40 * megabyte.length,
  );
  await assert.rejects(size("/gcs/storage/v1/b/balde/o?maxResults=1000"));
});

test("a copy of the stored files returns the same bytes", async (t) => {
  const run = (path, command, input) =>
    spawnSync(process.execPath, ["scripts/storage.mjs", command], {
      env: { ...process.env, STORAGE_PATH: path },
      input,
      maxBuffer: 1024 ** 3,
    });
  const [from, to, old] = [
    await directory(t),
    await directory(t),
    await directory(t),
  ];
  const tenant = randomUUID();
  const files = new Map([
    [`${tenant}/${randomUUID()}`, randomBytes(3 * 1024 * 1024 + 7)],
    [`${tenant}/${randomUUID()}`, Buffer.alloc(0)],
    [randomUUID(), Buffer.from('linha\n{"id":"x"}\n')],
  ]);
  await mkdir(join(from, "objects", tenant), { recursive: true });
  for (const path of [to, old]) await mkdir(join(path, "objects"));
  for (const [id, bytes] of files)
    await writeFile(join(from, "objects", id), bytes);
  const copy = run(from, "snapshot").stdout;
  assert.equal(run(to, "restore", copy).status, 0);
  for (const [id, bytes] of files)
    assert.ok(bytes.equals(await readFile(join(to, "objects", id))));
  const list = [...files].map(([id, bytes]) => `${id}|${digest(bytes)}`);
  assert.equal(run(to, "check", list.join("\n")).status, 0);
  // Copies made before large files existed can still be restored.
  const earlier = JSON.stringify(
    [...files].map(([id, bytes]) => ({
      id,
      sha256: digest(bytes),
      data: bytes.toString("base64"),
    })),
  );
  assert.equal(run(old, "restore", earlier).status, 0);
  assert.equal(run(old, "check", list.join("\n")).status, 0);
  const damaged = Buffer.from(copy);
  damaged[Math.floor(copy.length / 2)] ^= 1;
  const third = await directory(t);
  await mkdir(join(third, "objects"));
  assert.notEqual(run(third, "restore", damaged).status, 0);
  assert.notEqual(run(third, "restore", copy.subarray(0, 2000)).status, 0);
});
