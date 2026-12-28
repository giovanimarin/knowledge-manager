// What happens to a session while a page is being read. Usage:
// node scripts/session-reading-integration.mjs STATE COMMAND...
// STATE is the file used by history-integration.mjs. COMMAND runs SQL from its
// input against the same disposable database.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";

const [file, command, ...args] = process.argv.slice(2);
const { base, a } = JSON.parse(readFileSync(file, "utf8"));
const call = async (method, path, body) => {
  const response = await fetch(base + "/v1" + path, {
    method,
    headers: {
      Authorization: "Bearer " + a.token,
      "Content-Type": "application/json",
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
  });
  return { status: response.status, text: await response.text() };
};
const sql = (input) =>
  execFileSync(command, args, { input, encoding: "utf8" }).trim();
const made = async (path, body) => {
  const { status, text } = await call("POST", path, body);
  assert.equal(status, 200, path + " " + text);
  return JSON.parse(text).id;
};

const title = "Leitura " + Date.now().toString(36);
const spaceId = await made("/wiki/spaces", { title });
const page = await made("/wiki/pages", { spaceId, title, content: "Texto." });
const session = sql(`select id from km.session_families
  where member_id='${a.member}' and revoked_at is null order by last_seen desc limit 1;`);
assert.match(session, /^[a-f0-9-]{36}$/);
const change = (set) =>
  `update km.session_families set ${set} where id='${session}';`;

// Reading a page records the access, so holding the audit table stops the
// request in the middle. The session changes before it can go on.
async function during(set) {
  const holder = spawn(command, args, {
    stdio: ["pipe", "ignore", "inherit"],
  });
  const closed = new Promise((resolve) => holder.on("close", resolve));
  holder.stdin.end(
    `begin; lock table km.identity_audit in exclusive mode; select pg_sleep(1); ${change(set)} commit;`,
  );
  await pause(500);
  const started = performance.now();
  const result = await call("GET", "/wiki/pages/" + page);
  assert.ok(performance.now() - started > 200, "the request did not wait");
  assert.equal(await closed, 0);
  return result;
}

const digest = sql(
  `select access_digest from km.session_families where id='${session}';`,
);
const renewed = await during("access_digest=refresh_digest");
sql(change(`access_digest='${digest}'`));
assert.equal(renewed.status, 200, renewed.text);
assert.ok(renewed.text.includes(title));
console.log("sessão renovada durante a leitura não recusa a página");

sql(change("step_until=null"));
const confirmed = await during("step_until=now()+interval '5 minutes'");
assert.equal(confirmed.status, 200, confirmed.text);
console.log("código confirmado durante a leitura não recusa a página");

const revoked = await during("revoked_at=now()");
sql(change("revoked_at=null"));
assert.equal(revoked.status, 401);
assert.ok(!revoked.text.includes(title));
console.log("sessão revogada durante a leitura não recebe a página");

const together = await Promise.all(
  Array.from({ length: 6 }, (_, index) =>
    call("GET", ["/wiki/pages", "/wiki/spaces", "/sources"][index % 3]),
  ),
);
assert.deepEqual([...new Set(together.map(({ status }) => status))], [200]);
console.log("leituras simultâneas da mesma pessoa são atendidas");
const removed = await call("DELETE", "/wiki/pages/" + page, { revision: 1 });
assert.ok(removed.status < 500);
