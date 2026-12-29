import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { once } from "node:events";
import { test } from "node:test";
import {
  releasedProviders,
  seal,
  unseal,
  sourceCredential,
} from "../packages/foundation/dist/index.js";
import { destination, gateway } from "../scripts/source-gateway.mjs";
import { answering } from "./answering.mjs";
import { drive } from "../apps/worker/dist/sources/drive.js";
import { gcs } from "../apps/worker/dist/sources/gcs.js";
import { github } from "../apps/worker/dist/sources/github.js";
import { wanted } from "../apps/worker/dist/sources/provider.js";

process.env.KM_SOURCE_GATEWAY = "http://gateway";
process.env.KM_IDENTITY_KEY ??= "0".repeat(64);
const commit = "a".repeat(40);
const blob = (text) =>
  createHash("sha1")
    .update(`blob ${Buffer.byteLength(text)}\0${text}`)
    .digest("hex");
const source = (overrides = {}) => ({
  target: "org/repo",
  branch: null,
  folder: null,
  credential: null,
  cursor: null,
  native_cursor: null,
  ...overrides,
});

function answers(table, seen = []) {
  return async (url, init) => {
    seen.push({ url, headers: init.headers ?? {} });
    assert.equal(init.redirect, "error");
    const found = table[url.replace("http://gateway", "")];
    return found ? found() : new Response("{}", { status: 404 });
  };
}
const repository = (tree, extra = {}) => ({
  "/github/repos/org/repo": () =>
    Response.json({ id: 7, default_branch: "main" }),
  "/github/repos/org/repo/commits/main": () => new Response(commit),
  [`/github/repos/org/repo/git/trees/${commit}?recursive=1`]: () =>
    Response.json({ truncated: false, tree }),
  ...extra,
});
const entry = (path, more = {}) => ({
  path,
  type: "blob",
  mode: "100644",
  sha: blob("texto"),
  size: 5,
  ...more,
});

test("only the connectors the operator released are open", async () => {
  const none = answering(() => []);
  assert.deepEqual(await releasedProviders(none, "a"), []);
  const one = answering(() => [{ provider: "github" }]);
  assert.deepEqual(await releasedProviders(one, "a"), ["github"]);
  // Something unknown in the table opens nothing.
  const strange = answering(() => [{ provider: "slack" }]);
  assert.deepEqual(await releasedProviders(strange, "a"), []);
  const failing = answering(() => {
    throw new Error("unreachable");
  });
  await assert.rejects(releasedProviders(failing, "a"));
});

test("a stored key opens only for its own source and organization", async () => {
  const sealed = await seal("segredo", sourceCredential("t1", "s1"));
  assert.ok(!sealed.includes("segredo"));
  assert.equal(await unseal(sealed, sourceCredential("t1", "s1")), "segredo");
  await assert.rejects(unseal(sealed, sourceCredential("t2", "s1")));
  await assert.rejects(unseal(sealed, sourceCredential("t1", "s2")));
});

test("GitHub lists text files of one commit and links to what was read", async () => {
  const seen = [];
  const reader = github(
    answers(
      repository([
        entry("docs/guia do time.md"),
        entry("docs/logo.png"),
        entry("node_modules/x/README.md"),
        entry(".github/pull.md"),
        entry("atalho.md", { mode: "120000" }),
        { path: "docs", type: "tree", mode: "040000", sha: commit },
      ]),
      seen,
    ),
  );
  const listing = await reader.list(source());
  assert.deepEqual(listing, {
    cursor: commit,
    identity: "7",
    skipped: 4,
    files: [
      {
        key: "docs/guia do time.md",
        version: blob("texto"),
        url: `https://github.com/org/repo/blob/${commit}/docs/guia%20do%20time.md`,
      },
    ],
  });
  assert.ok(seen.every(({ headers }) => !headers.Authorization));
  const same = await reader.list(source({ cursor: commit }));
  assert.equal(same.files, null);
});

test("GitHub content must match the listed version", async () => {
  const file = { key: "a.md", version: blob("texto"), url: "x" };
  const path = `/github/repos/org/repo/git/blobs/${file.version}`;
  const seen = [];
  const read = (body) =>
    github(answers({ [path]: () => new Response(body) }, seen)).read(
      source({ credential: "chave" }),
      file,
    );
  assert.equal(Buffer.concat(await read("texto")).toString(), "texto");
  assert.equal(seen[0].headers.Authorization, "Bearer chave");
  await assert.rejects(read("outro"), { code: "unavailable" });
});

test("GitHub problems say whether the content must be hidden", async () => {
  const refused = (status, headers) =>
    github(async () => new Response("", { status, headers })).list(source());
  await assert.rejects(refused(401), { code: "key_rejected", denied: true });
  await assert.rejects(refused(404), { code: "not_found", denied: true });
  await assert.rejects(refused(403, { "x-ratelimit-remaining": "0" }), {
    code: "rate_limited",
    denied: false,
  });
  await assert.rejects(refused(500), { code: "unavailable", denied: false });
  await assert.rejects(
    github(answers(repository([entry("a.md")]))).list(
      source({ native_cursor: "8" }),
    ),
    { code: "replaced", denied: true },
  );
  await assert.rejects(
    github(
      answers(
        repository([], {
          [`/github/repos/org/repo/git/trees/${commit}?recursive=1`]: () =>
            Response.json({ truncated: true, tree: [] }),
        }),
      ),
    ).list(source()),
    { code: "too_many_files", denied: true },
  );
});

test("bucket reading follows pages and reads the listed generation", async () => {
  const seen = [];
  const reader = gcs(async (url, init) => {
    seen.push({ url, headers: init.headers });
    if (url.includes("alt=media")) return new Response("fala");
    return Response.json(
      url.includes("pageToken=n")
        ? { items: [{ name: "r/b.vtt", generation: "2", size: "4" }] }
        : {
            items: [
              { name: "r/a.vtt", generation: "1", size: "4" },
              { name: "r/video.mp4", generation: "1", size: "4" },
              { name: "r/", generation: "1", size: "0" },
            ],
            nextPageToken: "n",
          },
    );
  });
  const bucket = source({ target: "reunioes", folder: "r" });
  const listing = await reader.list(bucket);
  assert.deepEqual(
    listing.files.map(({ key, version }) => [key, version]),
    [
      ["r/a.vtt", "1"],
      ["r/b.vtt", "2"],
    ],
  );
  assert.equal(listing.skipped, 1);
  assert.equal(
    (await reader.list({ ...bucket, cursor: listing.cursor })).files,
    null,
  );
  await reader.read(bucket, listing.files[0]);
  assert.equal(
    seen.at(-1).url,
    "http://gateway/gcs/storage/v1/b/reunioes/o/r%2Fa.vtt?alt=media&generation=1",
  );
  assert.ok(seen.every(({ headers }) => !headers.Authorization));
});

test("a private bucket exchanges the key for a read-only token once", async () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  const credential = JSON.stringify({
    type: "service_account",
    client_email: "leitor@example.test",
    private_key: privateKey,
    token_uri: "https://invasor.example/token",
  });
  let exchanges = 0;
  const reader = gcs(async (url, init) => {
    if (url === "http://gateway/google-token") {
      exchanges++;
      const assertion = new URLSearchParams(init.body).get("assertion");
      const claims = JSON.parse(
        Buffer.from(assertion.split(".")[1], "base64url"),
      );
      assert.equal(claims.aud, "https://oauth2.googleapis.com/token");
      assert.equal(
        claims.scope,
        "https://www.googleapis.com/auth/devstorage.read_only",
      );
      return Response.json({ access_token: "passe" });
    }
    assert.equal(init.headers.Authorization, "Bearer passe");
    return Response.json({
      items: [{ name: "a.txt", generation: "1", size: "1" }],
    });
  });
  await reader.list(source({ target: "privado", credential }));
  await reader.list(source({ target: "privado", credential }));
  assert.equal(exchanges, 1);
  await assert.rejects(
    gcs(async () => new Response("{}", { status: 400 })).list(
      source({ target: "privado", credential }),
    ),
    { code: "key_rejected", denied: true },
  );
});

const driveKey = () => {
  const { privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });
  return JSON.stringify({
    type: "service_account",
    client_email: "leitor@example.test",
    private_key: privateKey,
  });
};
const googleDocument = "application/vnd.google-apps.document";
const googleFolder = "application/vnd.google-apps.folder";
const root = "raiz-000001";
// Answers like the Drive: one folder by itself, then its children by query.
function driveAnswers(children, more = {}) {
  const seen = [];
  const reader = drive(async (address, init) => {
    const url = new URL(address);
    seen.push({ url, headers: init.headers });
    if (url.pathname === "/google-token") {
      const claims = JSON.parse(
        Buffer.from(
          new URLSearchParams(init.body).get("assertion").split(".")[1],
          "base64url",
        ),
      );
      assert.equal(
        claims.scope,
        "https://www.googleapis.com/auth/drive.readonly",
      );
      return Response.json({ access_token: "passe" });
    }
    assert.equal(init.headers.Authorization, "Bearer passe");
    if (more.answer) {
      const answer = more.answer(url);
      if (answer) return answer;
    }
    if (url.pathname === "/drive/drive/v3/files/" + root)
      return Response.json({ name: "Reuniões", mimeType: googleFolder });
    const parent = /^'([^']+)' in parents and trashed = false$/.exec(
      url.searchParams.get("q") ?? "",
    )?.[1];
    if (parent)
      return Response.json({ files: children[parent] ?? [], ...more.listing });
    return new Response("conteúdo");
  });
  return { reader, seen };
}
const item = (id, name, extra = {}) => ({
  id,
  name,
  mimeType: "text/plain",
  size: "4",
  modifiedTime: "2026-12-28T10:00:00.000Z",
  capabilities: { canDownload: true },
  ...extra,
});

test("a Drive folder lists its subfolders and exports Meet transcripts", async () => {
  const { reader, seen } = driveAnswers({
    [root]: [
      item("doc-0000001", "Reunião 28/12 - Transcrição", {
        mimeType: googleDocument,
        size: undefined,
      }),
      item("pasta-00001", "2026", { mimeType: googleFolder }),
      item("video-00001", "gravacao.mp4"),
      item("preso-00001", "fechado.txt", {
        capabilities: { canDownload: false },
      }),
    ],
    "pasta-00001": [
      item("txt-0000001", "nota.txt"),
      item("txt-0000002", "nota.txt"),
      item(root, "volta", { mimeType: googleFolder }),
    ],
  });
  const folder = source({ target: root, credential: driveKey() });
  const listing = await reader.list(folder);
  assert.equal(listing.title, "Reuniões");
  assert.equal(listing.skipped, 2);
  assert.deepEqual(
    listing.files.map(({ key, name }) => [key, name]),
    [
      ["doc-0000001", "Reunião 28-12 - Transcrição.docx"],
      ["txt-0000001", "2026/nota.txt"],
      ["txt-0000002", "2026/nota.txt"],
    ],
  );
  assert.equal(
    listing.files[0].url,
    "https://drive.google.com/open?id=doc-0000001",
  );
  assert.equal(
    (await reader.list({ ...folder, cursor: listing.cursor })).files,
    null,
  );
  await reader.read(folder, listing.files[0]);
  assert.match(
    seen.at(-1).url.href,
    /files\/doc-0000001\/export\?mimeType=.*wordprocessingml/,
  );
  await reader.read(folder, listing.files[1]);
  assert.match(seen.at(-1).url.href, /files\/txt-0000001\?alt=media/);
});

test("Drive problems hide the folder only when the access is gone", async () => {
  const credential = driveKey();
  const folder = source({ target: root, credential });
  const refusal = (status, reason) => ({
    answer: () =>
      Response.json({ error: { errors: [{ reason }] } }, { status }),
  });
  for (const [more, code, denied] of [
    [refusal(404, "notFound"), "not_found", true],
    [refusal(403, "insufficientFilePermissions"), "not_found", true],
    [refusal(403, "accessNotConfigured"), "api_disabled", true],
    [refusal(403, "userRateLimitExceeded"), "rate_limited", false],
    [refusal(429, "rateLimitExceeded"), "rate_limited", false],
    [refusal(500, "backendError"), "unavailable", false],
    [{ listing: { incompleteSearch: true } }, "unavailable", false],
  ])
    await assert.rejects(driveAnswers({}, more).reader.list(folder), {
      code,
      denied,
    });
  const trashed = {
    answer: () => Response.json({ mimeType: googleFolder, trashed: true }),
  };
  await assert.rejects(driveAnswers({}, trashed).reader.list(folder), {
    code: "not_found",
    denied: true,
  });
  await assert.rejects(
    driveAnswers({}, refusal(404, "notFound")).reader.read(folder, {
      key: "a.txt",
      version: "txt-0000001:1:file",
      url: null,
    }),
    { code: "unavailable", denied: false },
  );
});

test("only text files of the chosen folder are wanted", () => {
  assert.ok(wanted("docs/a.md", 1, "docs"));
  assert.ok(!wanted("docs2/a.md", 1, "docs"));
  assert.ok(!wanted("a.md", 0, null));
  // The size of a file is not a reason to leave it out.
  assert.ok(wanted("a.md", 5 * 1024 ** 3, null));
});

test("the gateway knows only fixed addresses", () => {
  const to = (url, method = "GET") => destination(method, url);
  assert.deepEqual(to("/github/repos/a/b"), {
    url: "https://api.github.com/repos/a/b",
    key: true,
  });
  assert.equal(to(`/github-raw/a/b/${commit}/x/y.md`).key, false);
  for (const url of [
    "/github/user",
    "/github/repos/a/b/issues",
    "/github/repos/a/../../user",
    "/github/repos/a/%2e%2e/%2e%2e/user",
    "//evil.example/github/repos/a/b",
    `/github-raw/a/b/${commit}/../../../c`,
    `/github-raw/a/b/${commit}/x%2f%2e%2e%2f%2e%2e`,
    "/gcs/storage/v1/b/x",
    "/gcs/storage/v1/b/x/o?userProject=y",
    "/google-token",
    "/drive/drive/v3/about",
    "/drive/drive/v3/files/abc/permissions",
    "/drive/drive/v3/files/abc?fields=id&access_token=x",
  ])
    assert.equal(to(url), null, url);
  assert.equal(
    to("/drive/drive/v3/files/abc/export?mimeType=x").url,
    "https://www.googleapis.com/drive/v3/files/abc/export?mimeType=x",
  );
  assert.equal(to("/drive/drive/v3/files", "POST"), null);
  assert.equal(to("/github/repos/a/b", "POST"), null);
  assert.equal(
    to("/google-token", "POST").url,
    "https://oauth2.googleapis.com/token",
  );
});

test("the gateway withholds keys, redirects and unknown headers", async () => {
  const seen = [];
  const server = gateway(undefined, async (url, init) => {
    seen.push({ url, ...init });
    return new Response("corpo", {
      status: 302,
      headers: { location: "https://evil.example", "x-secret": "1" },
    });
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const base = "http://127.0.0.1:" + server.address().port;
  const get = (path) =>
    fetch(base + path, {
      headers: { Authorization: "Bearer k", Cookie: "c=1" },
      redirect: "manual",
    });
  const raw = await get(`/github-raw/a/b/${commit}/x.md`);
  assert.equal(raw.status, 302);
  assert.equal(raw.headers.get("location"), null);
  assert.equal(raw.headers.get("x-secret"), null);
  assert.equal(seen[0].headers.authorization, undefined);
  await get("/github/repos/a/b");
  assert.equal(seen[1].headers.authorization, "Bearer k");
  assert.equal(seen[1].headers.cookie, undefined);
  assert.equal(seen[1].redirect, "manual");
  assert.equal((await get("/github/user")).status, 404);
  assert.equal(seen.length, 2);
  server.close();
  server.closeAllConnections();
});
