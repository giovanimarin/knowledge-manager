// Backups made by themselves, how many stay, notices and the download. Runs
// inside scripts/interface-smoke.sh.
import assert from "node:assert/strict";
import { execFile, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import { promisify } from "node:util";
import { client, database, everydayUse, summary } from "./continuity.mjs";

const { base, operator, a, b } = JSON.parse(
  readFileSync(process.env.KM_FIXTURE, "utf8"),
);
const project = process.env.COMPOSE_PROJECT_NAME;
const files = process.env.KM_AI_DIR + "/backups/files";
const service = project + "-maintenance-1";
const platform = client(base, operator.token);
const person = client(base, a.token);
const overview = () => platform("GET", "/platform/backups");
const jobs = (origin = "schedule") =>
  Number(
    database(
      `select count(*) from km.maintenance_jobs where origin='${origin}'`,
    ),
  );
async function until(check, label, seconds = 60) {
  for (let i = 0; i < seconds * 4; i++) {
    const result = await check();
    if (result) return result;
    await pause(250);
  }
  assert.fail(label);
}
const idle = () =>
  until(async () => {
    const { job } = await overview();
    return ["done", "failed"].includes(job?.state) && job;
  }, "The backup had no end");
const zone = "America/Sao_Paulo";
const clock = (ms) =>
  new Date(ms).toLocaleTimeString("en-GB", {
    timeZone: zone,
    hour: "2-digit",
    minute: "2-digit",
  });
const agenda = (change = {}) => ({
  enabled: true,
  every: "day",
  weekday: 7,
  at: "03:00",
  zone,
  daily: 7,
  weekly: 4,
  ...change,
});
const save = (change, options) =>
  platform("PUT", "/platform/backups/schedule", agenda(change), options);
const notices = async (call) =>
  (await call("GET", "/notifications")).map(({ about }) => about);

// It starts off, with the suggestion of the owner, and needs the key.
const { next, ...suggested } = (await overview()).schedule;
assert.equal(next, null);
assert.deepEqual(suggested, agenda({ enabled: false }));
await save({}, { status: 409 });
const { key } = await platform("POST", "/platform/backups/recovery-key", {});
await platform("POST", "/platform/backups/recovery-key/confirmation", { key });
await person("PUT", "/platform/backups/schedule", agenda(), { status: 403 });
await save({ zone: "Lua/Mar" }, { status: 409 });
for (const wrong of [
  { at: "25:00" },
  { daily: 0 },
  { every: "hour" },
  { weekday: 8 },
])
  await save(wrong, { status: 400 });

const finish = await everydayUse(base, b.token, {
  space: b.space,
  question: b.question,
  answered: ({ citations }) => citations?.length > 0,
});

// Changed while everything runs. The next minute may be too close.
let when = Math.ceil(Date.now() / 60000) * 60000;
if (when - Date.now() < 3000) when += 60000;
await save({ at: clock(when) });
assert.equal(Date.parse((await overview()).schedule.next), when);
await until(() => jobs() === 1, "The hour passed without a backup", 75);
assert.equal((await idle()).state, "done");
assert.ok(Date.parse((await overview()).schedule.next) > when);
console.log("agenda mudada pela tela: backup na hora marcada, sem reinício");

// Two processes see the same hour. Only one asks.
const run = promisify(execFile);
const due = () =>
  run("docker", [
    ...["exec", project + "-db-1", "psql", "-XAtqU", "km_bootstrap"],
    ...["-d", "km", "-c", "select km.maintenance_due()"],
  ]).then(({ stdout }) => stdout.trim());
execFileSync("docker", ["stop", service]);
database(
  "update km.maintenance_settings set next_run_at=now()-interval '3 days'",
);
const asked = await Promise.all(Array.from({ length: 6 }, due));
assert.deepEqual(asked.filter((answer) => answer === "t").length, 1);
assert.equal(jobs(), 2);
// A second copy of the service waits for the first.
execFileSync("docker", ["start", service]);
const twin = project + "-maintenance-twin";
const settings = execFileSync(
  "docker",
  ["inspect", "-f", "{{json .Config.Env}}", service],
  { encoding: "utf8" },
);
execFileSync("docker", [
  ...["run", "-d", "--rm", "--name", twin],
  ...["--network", project + "_default", "--volumes-from", service],
  ...JSON.parse(settings).flatMap((entry) => ["-e", entry]),
  ...["--tmpfs", "/tmp", project + "-maintenance:0.1.0"],
]);
await idle();
database(
  "update km.maintenance_settings set next_run_at=now()-interval '3 days'",
);
await until(() => jobs() === 3, "The missed hours were not made up for");
await idle();
await pause(5000);
assert.equal(jobs(), 3);
execFileSync("docker", ["stop", twin]);
console.log("dois processos e três dias parado: um só backup");

// Sixty days of copies become the seven of the last days and four of weeks.
database(`with old as (select gen_random_uuid() id,t from
    generate_series(now()-interval '60 days',now()-interval '1 day','1 day') t)
  insert into km.maintenance_jobs(id,kind,state,origin,created_at,finished_at)
  select id,'backup','done','command',t,t from old`);
database(`insert into km.backups(id,taken_at,verified_at,size_bytes,objects,migration,duration_ms)
  select id,created_at,created_at,1,0,55,1 from km.maintenance_jobs
  where finished_at<now()-interval '20 hours'`);
const old = database(
  "select id from km.backups where size_bytes=1 order by taken_at",
).split("\n");
for (const id of old) writeFileSync(`${files}/${id}.kmbackup`, "x");
await platform("PATCH", "/platform/backups/" + old[0], { keep: true });
await person(
  "PATCH",
  "/platform/backups/" + old[0],
  { keep: false },
  { status: 403 },
);

// Failures come first, and erase nothing.
const good = database("select recovery_recipient from km.maintenance_settings");
const recipient = (value) =>
  database(`update km.maintenance_settings set recovery_recipient='${value}'`);
recipient("age1" + "q".repeat(58));
const stored = readdirSync(files).length;
for (let i = 0; i < 4; i++) {
  await platform("POST", "/platform/backups", {});
  assert.equal((await idle()).state, "failed");
}
assert.equal(readdirSync(files).length, stored);
await until(
  async () => (await notices(platform)).includes("backup-failed"),
  "The operator was not told about the failure",
);
assert.equal((await notices(person)).includes("backup-failed"), false);
recipient(good);
await platform("POST", "/platform/backups", {});
assert.equal((await idle()).state, "done");
await until(
  () => readdirSync(files).length < 20,
  "The former copies were not erased",
);
await pause(1000);
const { backups } = await overview();
assert.deepEqual(
  readdirSync(files).sort(),
  backups.map(({ id }) => id + ".kmbackup").sort(),
);
assert.ok(existsSync(`${files}/${old[0]}.kmbackup`));
const others = backups.filter(({ keep }) => !keep);
assert.ok(others.length >= 7 && others.length <= 11, String(others.length));
console.log(
  `falhas não apagam nada; depois, de 60 dias ficam ${others.length} cópias e a marcada`,
);

// More than a day without a good copy.
database(`update km.backups set verified_at=verified_at-interval '26 hours'`);
database(
  `update km.maintenance_settings set scheduled_since=now()-interval '9 days'`,
);
await until(
  async () => (await notices(platform)).includes("backup-late"),
  "The operator was not told about the delay",
);
const late = () =>
  database("select event from km.control_backup_alerts()").includes("late");
assert.equal(late(), true);
await save({ at: "23:00" });
assert.equal(late(), false);
console.log("avisos em Notificações, só para o operador");

// The encrypted copy, with a recent confirmation, once.
const [newest] = backups;
const path = `/platform/backups/${newest.id}/download`;
// The next copy of the same day would take its place.
await platform("PATCH", "/platform/backups/" + newest.id, { keep: true });
await person("POST", path, {}, { status: 403 });
database(`update km.session_families set step_until=now()-interval '1 day'
  where tenant_id='${operator.tenant}'`);
await platform("POST", path, {}, { status: 403 });
database(`update km.session_families set step_until=now()+interval '10 minutes'
  where tenant_id='${operator.tenant}'`);
// An address stops with the session that asked for it, and a backup made while
// one is open is still restorable.
const step = (change) =>
  database(`update km.session_families set ${change}
  where tenant_id='${operator.tenant}'`);
const unused = await platform("POST", path, {});
step("revoked_at=now()");
assert.equal((await fetch(base + unused.address)).status, 404);
step("revoked_at=null");
await platform("POST", path, {});
await platform("POST", "/platform/backups", {});
const { state, id: withOpen } = await idle();
assert.equal(state, "done");
const listed = execFileSync(
  "docker",
  [
    ...["exec", service, "sh", "-c"],
    `age -d -i /km-keys/backup.key /km-backups/${withOpen}.kmbackup | LC_ALL=C sed 1,2d | pg_restore -l`,
  ],
  { encoding: "utf8" },
);
assert.match(listed, /TABLE DATA km organizations /);
assert.doesNotMatch(
  listed,
  /TABLE DATA km (backup_downloads|backups|maintenance_jobs) /,
);
const { address } = await platform("POST", path, {});
const digest = (bytes) => createHash("sha256").update(bytes).digest("hex");
const received = await fetch(base + address);
assert.equal(received.status, 200);
assert.match(received.headers.get("content-disposition"), /\.kmbackup"$/);
assert.equal(
  digest(Buffer.from(await received.arrayBuffer())),
  digest(readFileSync(`${files}/${newest.id}.kmbackup`)),
);
assert.equal((await fetch(base + address)).status, 404);
assert.equal(
  (await fetch(base + "/v1/backup-files/" + "0".repeat(64))).status,
  404,
);
// The three addresses that were given, and none of the refusals.
assert.equal(
  database(`select count(*) from km.identity_audit
    where action='platform.backup.download' and resource_id='${newest.id}'`),
  "3",
);
console.log("baixar: idêntico, uma vez, com confirmação recente e auditoria");

const times = await finish();
console.log("uso da outra empresa durante tudo: " + summary(times));
process.exit();
