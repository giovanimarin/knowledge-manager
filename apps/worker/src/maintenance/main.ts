// Carries out what the operator asks for on the screen, one operation at a
// time. This service has no internet, no access to Docker and no open port.
import { setTimeout as pause } from "node:timers/promises";
import { rm, writeFile } from "node:fs/promises";
import {
  eraseRemoved,
  maintenanceDatabase,
  sql,
  type MaintenanceDatabase,
} from "@km/foundation";
import { backup, backupPath, discard } from "./backup.js";
import {
  catalog,
  clearStaged,
  closeArea,
  closeIdleArea,
  extract,
  refuse,
  test,
  type Asked,
} from "./area.js";
import { clearPrepared, tidyRestores, restoreCompany } from "./restore.js";
import { Failure, installationRecipient } from "./tools.js";

const log = (event: string) =>
  console.log(JSON.stringify({ service: "maintenance", event }));
const database = maintenanceDatabase();
const maxAttempts = 3;
type Job = Asked & { id: string; kind: string };

async function eraseExpired(held: MaintenanceDatabase) {
  // Left by a stop, or by a failure, between the two steps below.
  const erased = await sql<{ id: string }>`select id from km.backups
    where erased_at>clock_timestamp()-interval '30 days'`.execute(held);
  for (const { id } of erased.rows) await rm(backupPath(id), { force: true });
  const { rows } = await sql<{ id: string }>`
    select id from km.expired_backups()`.execute(held);
  for (const { id } of rows) {
    // The operator may have marked it meanwhile. After this it cannot be marked.
    const { numAffectedRows } =
      await sql`update km.backups set erased_at=clock_timestamp()
        where id=${id} and not keep and erased_at is null`.execute(held);
    if (numAffectedRows) await rm(backupPath(id), { force: true });
  }
}

await database.connection().execute(async (held) => {
  // Lasts as long as this connection. Another copy of the service waits.
  await sql`select pg_advisory_lock(71189054)`.execute(held);
  const recipient = await installationRecipient();
  await sql`update km.maintenance_settings set installation_recipient=${recipient},
    location=${process.env.KM_BACKUP_LOCATION ?? null}`.execute(held);
  log("ready");

  // What was running belongs to a service that stopped.
  const interrupted = await sql<Job & { state: string }>`
    update km.maintenance_jobs set stage=null,done=0,total=0,
      state=case when attempts<${maxAttempts} and kind<>'restore' then 'queued' else 'failed' end,
      problem=case when attempts<${maxAttempts} and kind<>'restore' then null else 'interrupted' end,
      finished_at=case when attempts<${maxAttempts} and kind<>'restore' then null else clock_timestamp() end
    where state='running' returning id,kind,state,backup_id backup,tenant_id tenant,catalog_id catalog`.execute(
    held,
  );
  for (const job of interrupted.rows)
    if (job.kind === "backup") await discard(job.id);
    else if (
      job.state === "failed" &&
      ["catalog", "recover"].includes(job.kind)
    )
      await refuse(database, job.kind, job, "interrupted");
  // What was open for a check does not stay after a stop.
  await clearStaged();
  await clearPrepared(database);
  await tidyRestores(database).catch(() => log("tidy_failed"));
  await closeArea().catch(() => log("area_down"));

  for (;;) {
    await sql`update km.maintenance_settings set seen_at=clock_timestamp()`.execute(
      held,
    );
    await writeFile("/tmp/alive", "");
    await sql`select km.maintenance_due()`.execute(held);
    await sql`select km.billing_due()`
      .execute(held)
      .catch(() => log("billing_failed"));
    // Nobody expects a company to go back long after it was confirmed.
    await sql`update km.maintenance_jobs set state='failed',problem='interrupted',finished_at=clock_timestamp()
      where kind='restore' and state='queued' and created_at<clock_timestamp()-interval '1 hour'`.execute(
      held,
    );
    const job = (
      await sql<Job>`update km.maintenance_jobs
        set state='running',attempts=attempts+1,started_at=clock_timestamp()
        where id=(select id from km.maintenance_jobs where state='queued'
          order by kind<>'backup',created_at limit 1)
        returning id,kind,backup_id backup,tenant_id tenant,catalog_id catalog`.execute(
        held,
      )
    ).rows[0];
    if (!job) {
      await eraseRemoved();
      await closeIdleArea().catch(() => {});
      await tidyRestores(database).catch(() => {});
      await pause(2000);
      continue;
    }
    let told = 0;
    let stage = "";
    const report = async (next: string, done = 0, total = 0) => {
      if (next === stage && Date.now() - told < 1000) return;
      stage = next;
      told = Date.now();
      await writeFile("/tmp/alive", "");
      await sql`with alive as (
          update km.maintenance_settings set seen_at=clock_timestamp())
        update km.maintenance_jobs set stage=${next},done=${done},total=${total}
          where id=${job.id}`.execute(held);
    };
    // The dump of a large database reports nothing by itself.
    const beat = setInterval(() => {
      void writeFile("/tmp/alive", "").catch(() => {});
      void sql`update km.maintenance_settings set seen_at=clock_timestamp()`
        .execute(database)
        .catch(() => {});
    }, 10000);
    const finished = (tx: MaintenanceDatabase) =>
      sql`update km.maintenance_jobs set state='done',stage=null,finished_at=clock_timestamp()
        where id=${job.id}`.execute(tx);
    try {
      if (job.kind === "backup") {
        const made = await backup(database, job.id, report);
        await sql`with made as (
            insert into km.backups(id,taken_at,verified_at,size_bytes,objects,migration,duration_ms)
            values(${job.id},${made.takenAt}::timestamptz,clock_timestamp(),${made.size},
              ${made.objects},${made.migration},${made.duration}))
          update km.maintenance_jobs set state='done',stage=null,finished_at=clock_timestamp()
            where id=${job.id}`.execute(held);
        // Only after a good copy, so a failure never erases another. What could
        // not be erased is tried again after the next one.
        await eraseExpired(held).catch(() => log("erase_failed"));
      } else {
        if (job.kind === "test") {
          await test(database, job.backup, report);
          await sql`update km.backups set tested_at=clock_timestamp(),test_problem=null
            where id=${job.backup}`.execute(held);
        } else if (job.kind === "restore")
          await restoreCompany(database, job, report);
        else if (job.kind === "catalog") await catalog(database, job, report);
        else await extract(database, job, report);
        await finished(held);
      }
      log(job.kind + "_ready");
    } catch (error) {
      const problem = error instanceof Failure ? error.problem : "unexpected";
      log(job.kind + "_failed_" + problem);
      if (job.kind === "test")
        await sql`update km.backups set tested_at=clock_timestamp(),test_problem=${problem}
          where id=${job.backup}`.execute(held);
      else if (job.kind === "catalog" || job.kind === "recover")
        await refuse(database, job.kind, job, problem);
      await sql`update km.maintenance_jobs set state='failed',problem=${problem},
        finished_at=clock_timestamp() where id=${job.id} and state<>'done'`.execute(
        held,
      );
    } finally {
      clearInterval(beat);
    }
  }
});
