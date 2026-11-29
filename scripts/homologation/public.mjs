import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { crawlSource } from "../ingestion/crawler.mjs";
import { gitSource } from "../ingestion/git.mjs";
import { restSource } from "../ingestion/rest.mjs";
import { pushSnapshot } from "../ingestion/push.mjs";

const repository = "giovanimarin/knowledge-manager";
const refs = [
  "44386aca6a6f0e89ee1b1cfe503a4204343e3277",
  "43198f5fe3e3d3b28a55a5bfce6df6bb4d7d5fb3",
];
const hash = (data) => createHash("sha256").update(data).digest("hex");
const [mode, identity, output] = process.argv.slice(2);
const session = JSON.parse(readFileSync(identity, "utf8"));
const base = process.env.KM_BASE_URL;
const report =
  mode === "dedicated"
    ? JSON.parse(readFileSync(output, "utf8"))
    : {
        repository,
        refs,
        sha: process.env.KM_LAB_HEAD,
        evidence: "public-upstream-with-disposable-local-km",
        results: {},
      };
const save = () =>
  writeFileSync(output, JSON.stringify(report, null, 2) + "\n");

async function call(
  method,
  path,
  { body, token = session.adminA, status = 200, origin = base } = {},
) {
  const response = await fetch(origin + "/v1" + path, {
    method,
    redirect: "error",
    signal: AbortSignal.timeout(12000),
    headers: {
      Authorization: "Bearer " + token,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  assert.equal(response.status, status, method + " " + path);
  return response.json();
}

async function inventory(name, ref) {
  if (name === "github") {
    const credential = process.env.KM_LAB_GITHUB_TOKEN;
    assert.ok(credential, "Ephemeral read-only API token required");
    const source = await gitSource({
      provider: "github",
      repository,
      ref,
      attestAcl: true,
      credential,
    });
    assert.equal(
      await source.allowsSpace(),
      true,
      "Repository must be publicly visible",
    );
    const publicMarkdown = await fetch(
      "https://raw.githubusercontent.com/" +
        repository +
        "/" +
        ref +
        "/stable.md",
      {
        credentials: "omit",
        redirect: "error",
        signal: AbortSignal.timeout(12000),
      },
    );
    assert.equal(publicMarkdown.status, 200, "Anonymous raw public read");
    const file = source.files.find((row) => row.remoteKey === "stable.md");
    assert.ok(file);
    assert.equal(
      hash(await source.read(file)),
      hash(await publicMarkdown.text()),
      "Anonymous raw and API bytes differ",
    );
    return source;
  }
  if (name === "rest") {
    const directory = "/gh/" + repository + "@" + ref + "/rest/";
    return restSource("https://cdn.jsdelivr.net" + directory + "start.json", {
      mode: "catalog",
      continuationPaths: [directory + "page.json"],
    });
  }
  const directory = "/" + repository + "/" + ref + "/www/";
  const found = await crawlSource(
    "https://raw.githubusercontent.com" + directory + "index.html",
  );
  const normalize = (file) => {
    assert.ok(file.remoteKey.startsWith(directory));
    return { ...file, remoteKey: file.remoteKey.slice(directory.length) };
  };
  // Immutable revisions have different raw URL prefixes. The synthetic lab's
  // declared source root maps both prefixes to the same relative identity.
  return {
    files: found.files.map(normalize),
    read: (file) =>
      found.read({ ...file, remoteKey: directory + file.remoteKey }),
  };
}

if (mode === "shared") {
  const { tenant, adminMemberA, adminB } = session;
  const db = (statement) =>
    execFileSync(
      "docker",
      [
        "compose",
        "--env-file",
        process.env.KM_ENV_FILE,
        "exec",
        "-T",
        "db",
        "psql",
        "-XAtq",
        "-v",
        "ON_ERROR_STOP=1",
        "-U",
        "km_bootstrap",
        "-d",
        "km",
        "-c",
        statement,
      ],
      { encoding: "utf8" },
    );
  const space = randomUUID(),
    role = randomUUID();
  db(`begin;
     insert into km.identity_resources(tenant_id,id,classification) values('${tenant}','${space}','internal');
     insert into km.wiki_spaces(tenant_id,id,title) values('${tenant}','${space}','PKG-05 public lab');
     insert into km.identity_roles(tenant_id,id,name,actions) values('${tenant}','${role}','Lab source',
       array['content.read','content.edit','content.publish','knowledge.govern','content.acl.manage']);
     insert into km.identity_grants(tenant_id,id,role_id,resource_id,member_id,effect)
       values('${tenant}',gen_random_uuid(),'${role}','${space}','${adminMemberA}','allow');
     update km.session_families set step_until=now()+interval '15 minutes' where tenant_id='${tenant}' and member_id='${adminMemberA}';
     commit;`);

  const selection = process.env.KM_LAB_CONNECTOR ?? "all";
  assert.ok(["all", "github"].includes(selection));
  for (const name of selection === "github"
    ? ["github"]
    : ["sites", "rest", "github"]) {
    const evidence = (report.results[name] = {
      transport:
        name === "github"
          ? "read-only-actions-token-and-anonymous-raw"
          : "anonymous-https",
      checks: [],
      phases: [],
      nativeRevocation: "pending",
    });
    const mark = (label) => {
      evidence.checks.push(label);
      save();
    };
    try {
      const source = await call("POST", "/ingestion/sources", {
        body: { title: "Public " + name, spaceId: space },
      });
      const prefix = "/ingestion/sources/" + source.id;
      if (name === "github")
        await call("PUT", prefix + "/connection", {
          body: {
            provider: "github",
            webhookSecret: randomBytes(32).toString("hex"),
          },
        });
      const read = () => call("GET", prefix + "/objects");
      async function sync(snapshot, state, expectCursor = state.cursor) {
        return pushSnapshot({
          snapshot: { ...snapshot, before: state.nativeCursor ?? null },
          source: source.id,
          base,
          session: session.adminA,
          mapped: name !== "github",
          expectedSyncCursor: expectCursor,
          expectedCredentialVersion: state.credentialVersion,
        });
      }
      const first = await inventory(name, refs[0]);
      const extension = { sites: ".html", github: ".md", rest: "" }[name];
      const keys = Object.fromEntries(
        ["stable", "gone", "added"].map((key) => [key, key + extension]),
      );
      const expectedCount = name === "sites" ? 3 : 2;
      async function record(snapshot, index) {
        assert.equal(snapshot.files.length, expectedCount);
        const files = [];
        for (const file of snapshot.files)
          files.push({
            key: file.remoteKey,
            version: file.version,
            sha256: hash(await snapshot.read(file)),
          });
        evidence.phases.push({
          ref: refs[index],
          checkpoint: snapshot.checkpoint ?? null,
          files,
        });
        save();
      }
      if (name === "github") assert.equal(await first.allowsSpace(), true);
      await record(first, 0);
      mark(
        name === "github"
          ? "public-api-read-and-anonymous-raw-cross-check"
          : "anonymous-https-read",
      );
      await sync(first, await read());
      const initial = await read();
      const find = (state, key) =>
        state.objects.find((row) => row.remote_key === keys[key]);
      const stable = find(initial, "stable"),
        gone = find(initial, "gone");
      assert.equal(stable?.state, "draft");
      assert.equal(gone?.state, "draft");
      const page = await call("GET", "/wiki/pages/" + stable.page_id);
      assert.equal(page.id, stable.page_id);
      const original = first.files.find(
        (file) => file.remoteKey === keys.stable,
      );
      assert.equal(
        hash(page.content),
        hash(await first.read(original)),
        "stored upstream bytes",
      );
      await call("POST", "/editor/pages/" + page.id + "/publication", {
        body: { revision: page.revision, expectedRevision: page.revision },
      });
      const chunksPath = "/ingestion/pages/" + page.id + "/chunks";
      let chunks;
      for (let attempt = 0; attempt < 40; attempt++) {
        chunks = await call("GET", chunksPath);
        if (chunks.length) break;
        await setTimeout(500);
      }
      assert.ok(chunks.length, "published source should be indexed");
      await call("GET", chunksPath, { token: adminB, status: 404 });
      await call("GET", prefix + "/objects", { token: adminB, status: 404 });
      await call("GET", "/wiki/pages/" + stable.page_id, {
        token: adminB,
        status: 404,
      });
      mark("real-ingestion-and-shared-tenant-denial");
      const repeat = await inventory(name, refs[0]);
      assert.equal(await sync(repeat, initial), 0);
      assert.equal((await read()).cursor, initial.cursor);
      mark("no-change-no-checkpoint-drift");
      const second = await inventory(name, refs[1]);
      await record(second, 1);
      await assert.rejects(
        sync(second, initial, randomUUID()),
        /changed after/,
      );
      assert.equal((await read()).cursor, initial.cursor);
      await sync(second, initial);
      const progressed = await read();
      assert.notEqual(progressed.cursor, initial.cursor);
      assert.equal(find(progressed, "stable").page_id, stable.page_id);
      assert.notEqual(find(progressed, "stable").version, stable.version);
      assert.equal(find(progressed, "added").state, "draft");
      assert.equal(find(progressed, "gone").state, "deleted");
      await call("GET", "/wiki/pages/" + gone.page_id, { status: 404 });
      if (name === "github")
        assert.equal(progressed.nativeCursor, second.checkpoint);
      evidence.checkpoint = {
        native: progressed.nativeCursor ?? null,
        localAdvanced: true,
      };
      mark("snapshot-update-add-delete-and-recovery");
      await call("DELETE", prefix + "/connection");
      await call("GET", "/wiki/pages/" + stable.page_id, { status: 404 });
      await call("GET", prefix + "/objects", { status: 404 });
      await call("GET", chunksPath, { status: 404 });
      mark("km-administered-withdrawal");
      evidence.sourceId = source.id;
      evidence.status = "passed";
    } catch (error) {
      evidence.status = "failed";
      // No response payloads, authorization headers or credential values.
      evidence.failure = {
        after: evidence.checks.at(-1) ?? "setup",
        message: error.message,
      };
      console.error(name + ": " + JSON.stringify(evidence.failure));
    }
    save();
  }
  if (
    Object.values(report.results).some((result) => result.status !== "passed")
  )
    process.exitCode = 1;
} else if (mode === "dedicated") {
  for (const result of Object.values(report.results).filter(
    (result) => result.status === "passed",
  )) {
    const path = "/ingestion/sources/" + result.sourceId + "/objects";
    await call("GET", path, {
      token: session.accessC,
      status: 401,
      origin: process.env.KM_SHARED_URL,
    });
    await call("GET", path, { token: session.adminA, status: 401 });
    await call("GET", path, { token: session.accessC, status: 404 });
    result.checks.push("dedicated-tenant-denial-both-directions");
  }
  save();
  console.log(JSON.stringify(report));
} else throw new Error("Expected shared or dedicated run");
