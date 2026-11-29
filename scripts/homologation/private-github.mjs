import assert from "node:assert/strict";
import { createHmac, timingSafeEqual, randomUUID } from "node:crypto";
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { setTimeout } from "node:timers/promises";
import { gitSource } from "../ingestion/git.mjs";
import { pushSnapshot } from "../ingestion/push.mjs";

export function repositoryPath(repo) {
  if (
    !/^[a-z0-9][a-z0-9-]{0,38}\/km-pkg05-private-[a-z0-9-]{1,40}$/i.test(
      repo ?? "",
    )
  )
    throw new Error("Disposable private repository name required");
  return "/repos/" + repo;
}

export function originalDelivery(delivery, key, ref) {
  const headers = Object.fromEntries(
    Object.entries(delivery.request?.headers ?? {}).map(([k, v]) => [
      k.toLowerCase(),
      v,
    ]),
  );
  const sig = headers["x-hub-signature-256"];
  const id = headers["x-github-delivery"];
  const supplied = delivery.request?.payload;
  const body =
    typeof supplied === "string" ? supplied : JSON.stringify(supplied);
  if (
    delivery.event !== "push" ||
    !/^[a-f0-9-]{36}$/i.test(id ?? "") ||
    !/^sha256=[a-f0-9]{64}$/.test(sig ?? "") ||
    !body ||
    JSON.parse(body).ref !== ref
  )
    throw new Error("Unusable GitHub delivery");
  const mac = createHmac("sha256", key).update(body).digest();
  if (!timingSafeEqual(mac, Buffer.from(sig.slice(7), "hex")))
    throw new Error("GitHub API representation does not preserve signed bytes");
  return { body, id, sig };
}

async function run(identity, output) {
  const steps = [];
  const report = {
    suite: "github-private-g4",
    source: "native-github-and-disposable-km",
    steps,
    status: "blocked",
  };
  const save = () =>
    writeFileSync(output, JSON.stringify(report, null, 2) + "\n", {
      mode: 0o600,
    });
  const mark = (step) => {
    steps.push(step);
    save();
  };
  save();
  try {
    const {
      KM_PRIVATE_REPO: repo,
      KM_PRIVATE_CONTROL: control,
      KM_PRIVATE_ROTATED: rotated,
      KM_PRIVATE_READER: reader,
      KM_PRIVATE_DENIED: denied,
      KM_PRIVATE_HOOK_ID: hook,
      KM_PRIVATE_WEBHOOK_SECRET: secret,
      KM_PRIVATE_ZERO_COST: cost,
    } = process.env;
    const root = repositoryPath(repo);
    assert.ok(
      cost === "confirmed" &&
        /^(0|[1-9][0-9]*)$/.test(hook ?? "") &&
        typeof secret === "string" &&
        secret.length >= 32 &&
        [control, rotated, reader, denied].every(Boolean) &&
        new Set([control, rotated, reader, denied]).size === 4,
      "Missing required protected environment configuration",
    );
    const { tenant, adminA, adminB, adminMemberA } = JSON.parse(
      readFileSync(identity, "utf8"),
    );
    const base = process.env.KM_BASE_URL;
    async function gh(token, path, status = 200, method = "GET", body) {
      assert.ok(
        path === "/user" || path === root || path.startsWith(root + "/"),
      );
      const r = await fetch("https://api.github.com" + path, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(12000),
        headers: {
          Authorization: "Bearer " + token,
          Accept: "application/vnd.github+json",
          "Content-Type": "application/json",
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert.equal(r.status, status, "GitHub status for approved operation");
      return r.status === 204 ? null : r.json();
    }
    async function km(method, path, body, token = adminA, status = 200) {
      const r = await fetch(base + "/v1" + path, {
        method,
        redirect: "error",
        signal: AbortSignal.timeout(12000),
        headers: {
          "Content-Type": "application/json",
          ...(token ? { Authorization: "Bearer " + token } : {}),
        },
        ...(body ? { body: JSON.stringify(body) } : {}),
      });
      assert.equal(r.status, status, "KM status for " + method + " " + path);
      return r.json();
    }
    const metadata = await gh(control, root);
    assert.ok(
      metadata.private === true &&
        !metadata.archived &&
        metadata.description === "KM PKG05 disposable",
      "Repository must have explicit disposable marker",
    );
    const [a, b] = await Promise.all([
      gh(reader, "/user"),
      gh(denied, "/user"),
    ]);
    assert.ok(
      a.id !== b.id &&
        /^[a-zA-Z0-9-]{1,39}$/.test(a.login) &&
        /^[a-zA-Z0-9-]{1,39}$/.test(b.login),
    );
    await gh(reader, root + "/contents/stable.md");
    await gh(denied, root + "/contents/stable.md", 404);
    await gh(rotated, root + "/contents/stable.md");
    assert.ok(
      (await gh(control, root + "/hooks/" + hook)).events.includes("push"),
      "Push webhook required",
    );
    mark("private-origin-two-identities");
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
        { stdio: ["ignore", "ignore", "ignore"] },
      );
    const space = randomUUID(),
      role = randomUUID();
    db(`insert into km.identity_resources(tenant_id,id,classification) values('${tenant}','${space}','internal');
      insert into km.wiki_spaces(tenant_id,id,title) values('${tenant}','${space}','Private GitHub lab');
      insert into km.identity_roles(tenant_id,id,name,actions) values('${tenant}','${role}','Lab',
       array['content.read','content.edit','content.publish','knowledge.govern','content.acl.manage']);
      insert into km.identity_grants(tenant_id,id,role_id,resource_id,member_id,effect)
       values('${tenant}',gen_random_uuid(),'${role}','${space}','${adminMemberA}','allow');
      update km.session_families set step_until=now()+interval '15 minutes' where tenant_id='${tenant}' and member_id='${adminMemberA}';`);
    const client = await km("POST", "/service-clients", {
      name: "Private lab runner",
      expiresAt: new Date(Date.now() + 3600000).toISOString(),
    });
    db(`insert into km.identity_grants(tenant_id,id,role_id,resource_id,client_id,effect)
        values('${tenant}',gen_random_uuid(),'${role}','${space}','${client.id}','allow');`);
    const runner = (
      await km(
        "POST",
        "/oauth/token",
        {
          grant_type: "client_credentials",
          client_id: client.id,
          client_secret: client.key,
        },
        null,
      )
    ).access_token;
    const source = await km("POST", "/ingestion/sources", {
      spaceId: space,
      title: "Private GitHub",
    });
    const path = "/ingestion/sources/" + source.id;
    const ref = "km-lab-" + randomUUID();
    const head = (
      await gh(
        control,
        root + "/commits/" + encodeURIComponent(metadata.default_branch),
      )
    ).sha;
    await gh(control, root + "/git/refs", 201, "POST", {
      ref: "refs/heads/" + ref,
      sha: head,
    });
    try {
      const mapping = [{ remote: a.login + ":" + a.id, member: adminMemberA }];
      const configure = (credential) =>
        km("PUT", path + "/connection", {
          provider: "github",
          target: repo + "@" + ref,
          runnerId: client.id,
          credential,
          principalMapping: mapping,
          webhookSecret: secret,
        });
      const first = await configure(control);
      const lease = await km("POST", path + "/credential", {}, runner);
      assert.equal(
        lease.credential === control,
        true,
        "Initial lease mismatch",
      );
      const sync = async (signals) => {
        const state = await km("GET", path + "/objects", undefined, runner);
        const credential = await km("POST", path + "/credential", {}, runner);
        const snapshot = await gitSource({
          provider: "github",
          repository: repo,
          ref,
          attestAcl: true,
          credential: credential.credential,
          principalIds: [mapping[0].remote],
        });
        await pushSnapshot({
          snapshot: { ...snapshot, before: state.nativeCursor ?? null },
          source: source.id,
          base,
          session: runner,
          nativePrincipals: [mapping[0].remote],
          signals,
          expectedCredentialVersion: credential.credentialVersion,
          expectedSyncCursor: state.cursor,
        });
        return km("GET", path + "/objects", undefined, runner);
      };
      const initial = await sync([]);
      const page = initial.objects.find(
        (row) => row.remote_key === "stable.md",
      )?.page_id;
      assert.ok(page, "Authorized document should be imported");
      const draft = await km("GET", "/wiki/pages/" + page);
      await km("POST", "/editor/pages/" + page + "/publication", {
        revision: draft.revision,
        expectedRevision: draft.revision,
      });
      const chunks = "/ingestion/pages/" + page + "/chunks";
      let indexed = false;
      for (let i = 0; i < 40 && !indexed; i++) {
        indexed = (await km("GET", chunks)).length > 0;
        if (!indexed) await setTimeout(500);
      }
      assert.ok(indexed, "Expected indexed content");
      await km("GET", chunks, undefined, adminB, 404);
      mark("private-ingestion-index-and-tenant-denial");
      const next = await configure(rotated);
      assert.equal(next.credentialVersion, first.credentialVersion + 1);
      const renewed = await km("POST", path + "/credential", {}, runner);
      assert.equal(
        renewed.credential === rotated,
        true,
        "Rotated lease mismatch",
      );
      await km(
        "POST",
        path + "/sync",
        {
          id: randomUUID(),
          cursor: initial.cursor,
          nextCursor: randomUUID(),
          credentialVersion: first.credentialVersion,
          entries: [],
        },
        runner,
        409,
      );
      mark("km-lease-rotation-old-generation-denied");
      await gh(control, root + "/contents/" + ref + ".md", 201, "PUT", {
        message: "Synthetic PKG-05 lab event",
        branch: ref,
        content: Buffer.from("Synthetic laboratory document\n").toString(
          "base64",
        ),
      });
      const deliveries = root + "/hooks/" + hook + "/deliveries";
      let event;
      for (let i = 0; i < 15 && !event; i++) {
        for (const row of await gh(control, deliveries + "?per_page=10")) {
          if (row.event !== "push") continue;
          const delivery = await gh(control, deliveries + "/" + row.id);
          try {
            event = originalDelivery(delivery, secret, "refs/heads/" + ref);
            break;
          } catch {
            /* unrelated or unverifiable */
          }
        }
        if (!event) await setTimeout(2000);
      }
      assert.ok(
        event,
        "No real delivery with reproducible signed bytes; use an approved raw receiver",
      );
      const hookResponse = await fetch(
        base + "/v1/ingestion/hooks/" + tenant + "/" + source.id,
        {
          method: "POST",
          redirect: "error",
          signal: AbortSignal.timeout(12000),
          headers: {
            "Content-Type": "application/json",
            "X-GitHub-Delivery": event.id,
            "X-Hub-Signature-256": event.sig,
            "X-GitHub-Event": "push",
          },
          body: event.body,
        },
      );
      assert.equal(
        hookResponse.status,
        200,
        "Original signed delivery rejected",
      );
      await hookResponse.body?.cancel();
      await sync([event.id]);
      assert.equal(
        (await km("GET", path + "/signals", undefined, runner)).some(
          (row) => row.delivery === event.id,
        ),
        false,
      );
      mark("real-github-push-delivery-verified-and-consumed");
      await gh(
        control,
        root + "/collaborators/" + encodeURIComponent(a.login),
        204,
        "DELETE",
      );
      await gh(reader, root + "/contents/stable.md", 404);
      await gh(rotated, root + "/contents/stable.md");
      await sync([]);
      await km("GET", "/wiki/pages/" + page, undefined, adminA, 404);
      await km("GET", chunks, undefined, adminA, 404);
      mark("native-revocation-followed-by-reconciliation");
      report.status = "passed";
      save();
    } finally {
      await gh(control, root + "/git/refs/heads/" + ref, 204, "DELETE");
    }
  } catch {
    report.status = steps.length ? "incomplete" : "blocked";
    save();
    console.error(
      "Private lab stopped. See the last recorded checkpoint; sensitive diagnostics are suppressed.",
    );
    process.exitCode = 1;
  }
}

if (process.argv[1]?.endsWith("/private-github.mjs"))
  await run(...process.argv.slice(2));
