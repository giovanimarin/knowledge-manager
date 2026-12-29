// The operator makes a backup with everyone working, and it is restored in an
// empty installation. Runs inside scripts/interface-smoke.sh.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  copyFileSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statfsSync,
  writeFileSync,
} from "node:fs";
import { setTimeout as pause } from "node:timers/promises";
import {
  client,
  containers,
  database,
  everydayUse,
  make,
  publish,
  summary,
} from "./continuity.mjs";
import { manyPages } from "./sample-files.mjs";

const { base, operator, a, b } = JSON.parse(
  readFileSync(process.env.KM_FIXTURE, "utf8"),
);
const project = process.env.COMPOSE_PROJECT_NAME;
const state = process.env.KM_AI_DIR;
const files = state + "/backups/files";
const platform = client(base, operator.token);
const person = client(base, a.token);
const service = project + "-maintenance-1";
const inside = (...parameters) =>
  execFileSync("docker", ["exec", service, ...parameters], {
    encoding: "utf8",
  }).trim();
const overview = () => platform("GET", "/platform/backups");
async function ended() {
  for (let i = 0; i < 600; i++) {
    const { job } = await overview();
    if (["done", "failed"].includes(job.state)) return job;
    await pause(200);
  }
  assert.fail("The backup had no end");
}
async function running(id, stage) {
  for (let i = 0; i < 2000; i++) {
    const now = database(
      `select coalesce(stage,'') from km.maintenance_jobs where id='${id}'`,
    );
    if (now === stage) return;
    await pause(20);
  }
  assert.fail("The backup did not reach " + stage);
}
async function send(name, bytes) {
  const { id } = await person("POST", "/sources/uploads", {
    space: a.space,
    name,
    size: bytes.length,
    modified: 1,
  });
  const step = 4 * 1024 * 1024;
  for (let at = 0; at < bytes.length; at += step)
    await person(
      "POST",
      `/sources/uploads/${id}/parts?at=${at}`,
      bytes.subarray(at, at + step),
    );
  return person("POST", `/sources/uploads/${id}/completion`, {});
}

// Only the operator, and only after the recovery key is saved.
await person("GET", "/platform/backups", null, { status: 403 });
await person("POST", "/platform/backups", {}, { status: 403 });
let status = await overview();
assert.deepEqual(
  [status.service, status.key, status.backups],
  [true, "missing", []],
);
const early = await platform("POST", "/platform/backups", {}, { status: 409 });
assert.equal(early.code, "backup_key_missing");
const first = await platform("POST", "/platform/backups/recovery-key", {});
const { key } = await platform("POST", "/platform/backups/recovery-key", {});
await platform(
  "POST",
  "/platform/backups/recovery-key/confirmation",
  { key: first.key },
  { status: 409 },
);
await platform("POST", "/platform/backups/recovery-key/confirmation", { key });
assert.equal(
  database(`select count(*) from km.maintenance_settings s
  where s::text like '%SECRET%'`),
  "0",
);
console.log("backup exige a chave guardada, e o banco só tem a parte pública");

const pages = 60;
const book = (name) =>
  manyPages(pages, (page) => `Livro ${name}, pagina ${page}.`, 700000);
for (const name of ["um", "dois", "tres", "quatro"])
  await send(`livro-${name}.pdf`, book(name));
const { sources } = await person("GET", "/sources");
const source = sources.find(({ provider }) => provider === "upload");
for (let i = 0; i < 400; i++) {
  const { documents } = await person("GET", `/sources/${source.id}/documents`);
  if (documents.every(({ state }) => state === "ready")) break;
  assert.ok(i < 399, "The books were not prepared");
  await pause(500);
}

const usage = {
  space: b.space,
  question: b.question,
  answered: ({ citations }) => citations?.length > 0,
};
const quiet = await everydayUse(base, b.token, usage);
await pause(8000);
const calm = await quiet();
console.log("sem backup: " + summary(calm));

// People write, send and erase while it copies.
const finish = await everydayUse(base, b.token, usage);
let writing = true;
const changes = (async () => {
  for (let i = 0; writing; i++) {
    await publish(person, a.space, "Durante " + i, "Texto escrito " + i);
    await send(`nota-${i}.txt`, Buffer.from("Uma nota curta " + i));
    if (i % 2)
      await person(
        "DELETE",
        `/sources/${source.id}/documents?key=nota-${i - 1}.txt`,
      );
  }
})();
await pause(1500);
const { job } = await platform("POST", "/platform/backups", {});
const same = await platform("POST", "/platform/backups", {});
assert.equal(same.job, job);
await running(job, "files");
const kept = "livro-um.pdf";
await person("DELETE", `/sources/${source.id}/documents?key=${kept}`);
assert.equal((await ended()).state, "done");
for (let i = 0; i < 2; i++) {
  await platform("POST", "/platform/backups", {});
  assert.equal((await ended()).state, "done");
}
writing = false;
await changes;
const times = await finish();
console.log("durante três backups: " + summary(times));

status = await overview();
assert.equal(status.backups.length, 3);
const made = status.backups.find(({ id }) => id === job);
assert.ok(made.size_bytes > 100 * 1024 * 1024 && made.taken_at);
assert.doesNotMatch(
  JSON.stringify(status),
  /livro|nota-|Primeira|Segunda|example/,
);
console.log(
  `backup de ${Math.round(made.size_bytes / 1048576)} MB em ${made.duration_ms} ms, com escrita, envio e exclusão`,
);
await pause(5000);
assert.equal(inside("sh", "-c", "ls -A /var/lib/km/removed | wc -l"), "0");
assert.equal(inside("sh", "-c", "ls -A /var/lib/km-maintenance | wc -l"), "0");
const secret = /^KM_IDENTITY_KEY=(.+)$/m.exec(
  readFileSync(process.env.KM_ENV_FILE, "utf8"),
)[1];
const file = `${files}/${job}.kmbackup`;
for (const open of [secret, "SECRET-KEY", "Livro um", "PGDMP"])
  assert.equal(readFileSync(file).includes(open), false);

// A stop halfway: the same request goes on and leaves nothing behind.
const again = await platform("POST", "/platform/backups", {});
await running(again.job, "files");
execFileSync("docker", ["kill", service]);
execFileSync("docker", ["start", service]);
assert.equal((await ended()).state, "done");
assert.equal(
  database(`select attempts from km.maintenance_jobs where id='${again.job}'`),
  "2",
);
assert.equal(readdirSync(files).length, 4);
console.log("queda no meio: o mesmo pedido recomeça e termina");

// A damaged file never becomes a backup.
const [tenant, object] = database(`select tenant_id||' '||id
  from km.wiki_attachments where object_size>1000000 limit 1`).split(" ");
const damage = () =>
  inside(
    "node",
    "-e",
    `const fs=require("fs");const f=fs.openSync("/var/lib/km/objects/${tenant}/${object}","r+");
     const b=Buffer.alloc(1);fs.readSync(f,b,0,1,5000);b[0]^=255;fs.writeSync(f,b,0,1,5000)`,
  );
damage();
await platform("POST", "/platform/backups", {});
const refused = await ended();
assert.deepEqual([refused.state, refused.problem], ["failed", "corrupted"]);
damage();

// A full disk, in the middle of the writing and before starting.
const recipient = database(
  "select recovery_recipient from km.maintenance_settings",
);
assert.equal(
  inside(
    ...["node", "--input-type=module", "-e"],
    `import { encrypt } from "/app/worker/dist/maintenance/tools.js";
     async function* endless() { for (;;) yield Buffer.alloc(1000000); }
     await encrypt(endless(), ["${recipient}"], "/tmp/copy")
       .catch((error) => console.log(error.problem));`,
  ),
  "disk_full",
);
inside("rm", "/tmp/copy");
const filler = state + "/filler";
const { bavail, bsize } = statfsSync(state);
execFileSync("fallocate", [
  "-l",
  String(bavail * bsize - 400 * 1024 * 1024),
  filler,
]);
await platform("POST", "/platform/backups", {});
const crowded = await ended();
rmSync(filler);
assert.deepEqual([crowded.state, crowded.problem], ["failed", "disk_full"]);
assert.equal((await overview()).backups.length, 4);
assert.equal(readdirSync(files).length, 4);
console.log("arquivo danificado e disco cheio: erro claro, fora da lista");

const before = containers();
await make("backup");
assert.equal((await overview()).backups.length, 5);
assert.deepEqual(containers(), before);
console.log("make backup: mesma lista da tela");

// Without the service, what is erased still leaves, and the command says so.
execFileSync("docker", ["stop", service]);
await person("DELETE", `/sources/${source.id}/documents?key=livro-dois.pdf`);
const left = () =>
  execFileSync(
    "docker",
    [
      ...["exec", project + "-worker-1", "sh", "-c"],
      "ls -A /var/lib/km/removed | wc -l",
    ],
    { encoding: "utf8" },
  ).trim();
await Promise.all([
  assert.rejects(make("backup")),
  (async () => {
    for (let i = 0; left() !== "0"; i++) {
      assert.ok(i < 45, "Removed files stayed without the service");
      await pause(1000);
    }
  })(),
]);
execFileSync("docker", ["start", service]);
assert.equal((await ended()).state, "done");
console.log("serviço parado: exclusões valem, e o pedido espera por ele");

// An empty installation, with only the file and the recovery key.
const place = state + "/restored";
mkdirSync(place);
writeFileSync(place + "/key.txt", key + "\n");
copyFileSync(file, place + "/copy.kmbackup");
const counted = (name) =>
  execFileSync(
    "docker",
    [
      ...["exec", name, "psql", "-XAtqU", "km_bootstrap", "-d", "km", "-c"],
      `select (select count(*) from km.wiki_attachments where filename='${kept}'),
        (select count(*) from km.organizations where state='active'),
        (select count(*) from km.wiki_pages where title='Portaria')`,
    ],
    { encoding: "utf8" },
  ).trim();
Object.assign(process.env, {
  COMPOSE_PROJECT_NAME: project + "-restored",
  KM_ENV_FILE: place + "/environment",
  KM_AI_DIR: place + "/state",
  KM_WEB_PORT: "3116",
});
writeFileSync(place + "/wrong.txt", first.key + "\n");
await assert.rejects(
  make("restore", `FILE=${place}/copy.kmbackup`, `KEY=${place}/wrong.txt`),
);
// The same place serves for another attempt.
// The restoration compares every file with the database before opening.
await make("restore", `FILE=${place}/copy.kmbackup`, `KEY=${place}/key.txt`);
assert.equal(counted(project + "-restored-db-1"), "1|0|3");
// The restored place makes its own backups, with the same recovery key.
await make("backup");
assert.match(
  readFileSync(process.env.KM_ENV_FILE, "utf8"),
  new RegExp("^KM_IDENTITY_KEY=" + secret + "$", "m"),
);
console.log("restaurado em ambiente vazio: banco e arquivos conferem");
process.exit();
