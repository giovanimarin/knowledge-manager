import type { ServerResponse } from "node:http";
import { createHash } from "node:crypto";
import { open } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { sql, type Dependencies } from "@km/foundation";
import { recordNotification } from "../channels/notifications.js";
import { IdentityError } from "../identity/security.js";

export const ticketDigest = (ticket: string) =>
  createHash("sha256").update(ticket).digest("hex");

// The browser saves a large file only from an address of its own, which cannot
// carry the session. The address opens one encrypted copy, once, for a minute.
export async function sendBackup(
  dependencies: Dependencies,
  ticket: string,
  response: ServerResponse,
) {
  const folder = process.env.KM_BACKUP_PATH;
  const { rows } = await sql<{ backup: string; taken_at: Date }>`
    select backup,taken_at from km.use_backup_ticket(${ticketDigest(ticket)})`.execute(
    dependencies.database,
  );
  const found = rows[0];
  if (!folder || !found) throw new IdentityError(404);
  const file = await open(join(folder, found.backup + ".kmbackup")).catch(
    () => {
      throw new IdentityError(404);
    },
  );
  try {
    const { size } = await file.stat();
    response.writeHead(200, {
      "Content-Type": "application/octet-stream",
      "Content-Length": size,
      "Content-Disposition": `attachment; filename="km-${found.taken_at.toISOString().slice(0, 16).replace(/[-:]/g, "")}.kmbackup"`,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
    });
    // Leaving halfway ends only the download.
    await pipeline(file.createReadStream(), response).catch(() =>
      response.destroy(),
    );
  } finally {
    await file.close().catch(() => {});
  }
}

// Tells the operators, in Notifications, about a failure or a missing backup.
export function runBackupAlerts(
  dependencies: Dependencies,
  operators = process.env.KM_PLATFORM_OPERATORS ?? "",
) {
  const people = operators
    .split(/\s*,\s*/)
    .map((entry) => entry.trim().split("/"))
    .filter((parts): parts is [string, string] => parts.length === 2);
  const turn = async () => {
    const { rows } = await sql<{ event: string }>`
      select event from km.control_backup_alerts()`.execute(
      dependencies.database,
    );
    for (const { event } of rows)
      for (const [tenant, member] of people)
        await dependencies.inTenant(tenant, (tx) =>
          recordNotification(tx, tenant, member, {
            key: event,
            category: "security",
            critical: true,
          }),
        );
  };
  const timer = setInterval(() => {
    // The database may be restarting. The next turn tries again.
    void turn().catch(() => {});
  }, 15000);
  timer.unref();
  return () => clearInterval(timer);
}
