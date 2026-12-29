import { generateX25519Identity, identityToRecipient } from "age-encryption";
import { sql, type TenantTransaction } from "@km/foundation";
import { randomBytes } from "node:crypto";
import { ticketDigest } from "./backup-files.js";
import { id, IdentityError, string } from "../identity/security.js";
import { audit } from "../identity/sessions.js";

// The operator asks and follows. The maintenance service does the work, and
// nothing here shows what is inside a backup.
export async function backups(
  tx: TenantTransaction,
  tenant: string,
  actor: string,
  session: string,
  method: string,
  path: string,
  body: Record<string, unknown>,
) {
  const record = (action: string, resource: string | null = null) =>
    audit(
      tx,
      tenant,
      actor,
      "platform.backup." + action,
      "success",
      resource ?? undefined,
    );
  const setKey = async (recipient: string, confirm: boolean) => {
    const { rows } = await sql<{
      accepted: boolean;
    }>`select km.control_backup_key(${recipient},${confirm}) accepted`.execute(
      tx,
    );
    return rows[0]?.accepted === true;
  };
  if (path === "/v1/platform/backups" && method === "GET") {
    const { rows } = await sql<{
      overview: Record<string, unknown>;
    }>`select km.control_backup_overview() overview`.execute(tx);
    return rows[0]?.overview;
  }
  if (path === "/v1/platform/backups" && method === "POST") {
    const { rows } = await sql<{
      job: string | null;
    }>`select km.control_backup_request('manual') job`.execute(tx);
    const job = rows[0]?.job;
    if (!job) throw new IdentityError(409, "backup_key_missing");
    await record("request", job);
    return { job };
  }
  if (path === "/v1/platform/backups/recovery-key" && method === "POST") {
    // Shown once. Only its public half is stored.
    const key = await generateX25519Identity();
    if (!(await setKey(await identityToRecipient(key), false)))
      throw new IdentityError(409);
    await record("key.create");
    return { key };
  }
  if (
    path === "/v1/platform/backups/recovery-key/confirmation" &&
    method === "POST"
  ) {
    const recipient = await identityToRecipient(
      string(body.key, 100).trim().toUpperCase(),
    ).catch(() => "");
    if (!recipient || !(await setKey(recipient, true)))
      throw new IdentityError(409, "backup_key_different");
    await record("key.confirm");
    return { confirmed: true };
  }
  if (path === "/v1/platform/backups/schedule" && method === "PUT") {
    const { enabled, every, weekday, at, zone, daily, weekly } = body;
    const whole = (value: unknown, least: number, most: number) =>
      Number.isInteger(value) &&
      (value as number) >= least &&
      (value as number) <= most;
    if (
      typeof enabled !== "boolean" ||
      !["day", "week"].includes(every as string) ||
      !whole(weekday, 1, 7) ||
      !/^([01]\d|2[0-3]):[0-5]\d$/.test(string(at, 5)) ||
      !whole(daily, 1, 60) ||
      !whole(weekly, 0, 52)
    )
      throw new IdentityError(400);
    const before = (
      await sql<{
        schedule: { daily: number; weekly: number };
      }>`select km.control_backup_overview()->'schedule' schedule`.execute(tx)
    ).rows[0]!.schedule;
    const { rows } = await sql<{ saved: boolean }>`
      select km.control_backup_schedule(${enabled},${every},${weekday}::int,
        ${at}::time,${string(zone, 64)},${daily}::int,${weekly}::int) saved`.execute(
      tx,
    );
    if (!rows[0]?.saved) throw new IdentityError(409, "backup_schedule");
    // Fewer copies means that some will be erased, so it is told apart.
    if ((daily as number) < before.daily || (weekly as number) < before.weekly)
      await record("schedule.fewer");
    await record(enabled ? "schedule.on" : "schedule.off");
    return { saved: true };
  }
  const one = /^\/v1\/platform\/backups\/([^/]+)(\/download|\/test)?$/.exec(
    path,
  );
  if (one && one[2] === "/test" && method === "POST") {
    const backup = id(one[1]);
    const { rows } = await sql<{
      job: string | null;
    }>`select km.control_backup_test(${backup}) job`.execute(tx);
    if (!rows[0]?.job) throw new IdentityError(404);
    await record("test", backup);
    return { job: rows[0].job };
  }
  if (one && one[2] === "/download" && method === "POST") {
    const backup = id(one[1]);
    const ticket = randomBytes(32).toString("hex");
    const { rows } = await sql<{ ready: boolean }>`
      select km.control_backup_ticket(${backup},${ticketDigest(ticket)},${tenant},${session}) ready`.execute(
      tx,
    );
    if (!rows[0]?.ready) throw new IdentityError(404);
    await record("download", backup);
    return { address: "/v1/backup-files/" + ticket };
  }
  if (one && !one[2] && method === "PATCH") {
    const backup = id(one[1]);
    if (typeof body.keep !== "boolean") throw new IdentityError(400);
    const { rows } = await sql<{ saved: boolean }>`
      select km.control_backup_keep(${backup},${body.keep}) saved`.execute(tx);
    if (!rows[0]?.saved) throw new IdentityError(404);
    await record(body.keep ? "keep" : "release", backup);
    return { keep: body.keep };
  }
  throw new IdentityError(404);
}
