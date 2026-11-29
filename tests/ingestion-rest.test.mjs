import assert from "node:assert/strict";
import { test } from "node:test";
import { restSource } from "../scripts/ingestion/rest.mjs";

const endpoint = "https://feed.example.invalid/catalog";
const item = (id, text = "Conteúdo") => ({ id, title: "Título", text });
const reply = (payload) => Response.json(payload);

test("REST catalog returns complete ordered inventory and fingerprints content changes", async () => {
  const request = async (url, options) => {
    assert.equal(options.redirect, "error");
    assert.equal(options.credentials, "omit");
    assert.equal(options.headers.Authorization, undefined);
    return url.search
      ? reply({ revision: "v1", next: null, items: [item("b")] })
      : reply({ revision: "v1", next: "?page=2", items: [item("a")] });
  };
  const snapshot = await restSource(endpoint, { mode: "catalog", request });
  assert.deepEqual(
    snapshot.files.map((file) => file.remoteKey),
    ["a", "b"],
  );
  assert.equal(await snapshot.read(snapshot.files[0]), "Conteúdo");
  const updated = await restSource(endpoint, {
    mode: "catalog",
    request: async () =>
      reply({ revision: "v2", next: null, items: [item("a", "Atualizado")] }),
  });
  assert.notEqual(updated.files[0].version, snapshot.files[0].version);
  assert.deepEqual(
    updated.files.map((file) => file.remoteKey),
    ["a"],
  );
});

test("REST rejects changed revision, unsafe pagination, loops, duplicates and partial listings", async () => {
  for (const next of [
    "//outside.example.invalid/catalog",
    "/another",
    "?page=2#hash",
    "",
  ]) {
    await assert.rejects(
      restSource(endpoint, {
        mode: "catalog",
        request: async () => reply({ revision: "v", next, items: [item("a")] }),
      }),
    );
  }
  for (const pair of [
    ["v2", null, "b"],
    ["v1", null, "a"],
    ["v1", "?page=2", "b"],
  ]) {
    await assert.rejects(
      restSource(endpoint, {
        mode: "catalog",
        request: async (url) =>
          url.search
            ? reply({
                revision: pair[0],
                next: pair[1],
                items: [item(pair[2])],
              })
            : reply({ revision: "v1", next: "?page=2", items: [item("a")] }),
      }),
    );
  }
  await assert.rejects(
    restSource(endpoint, {
      mode: "catalog",
      request: async () => reply({ revision: "v", items: [] }),
    }),
  );
  await assert.rejects(
    restSource("http://outside.example.invalid/catalog", {
      request: async () => assert.fail("no HTTP request"),
    }),
  );
});

test("REST document uses one stable key and rejects unauthorized or non-JSON responses", async () => {
  const positive = await restSource(endpoint, {
    request: async () => reply({ description: "public" }),
  });
  assert.equal(positive.files[0].remoteKey, "document");
  assert.deepEqual(JSON.parse(await positive.read(positive.files[0])), {
    description: "public",
  });
  await assert.rejects(
    restSource(endpoint, {
      request: async () => new Response("denied", { status: 403 }),
    }),
  );
  await assert.rejects(
    restSource(endpoint, { request: async () => new Response("<html>") }),
  );
});

test("REST accepts an explicitly authorized sibling continuation and rejects arbitrary paths", async () => {
  const request = async (url) =>
    url.pathname === "/catalog"
      ? reply({ revision: "v1", next: "page.json", items: [item("a")] })
      : reply({ revision: "v1", next: null, items: [item("b")] });
  assert.equal(
    (
      await restSource(endpoint, {
        mode: "catalog",
        request,
        continuationPaths: ["/page.json"],
      })
    ).files.length,
    2,
  );
  await assert.rejects(
    restSource(endpoint, {
      mode: "catalog",
      request,
      continuationPaths: ["//evil.invalid/page.json"],
    }),
  );
  await assert.rejects(restSource(endpoint, { mode: "catalog", request }));
});
