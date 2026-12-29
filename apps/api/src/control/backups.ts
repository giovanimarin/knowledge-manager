import { generateX25519Identity, identityToRecipient } from "age-encryption";
import { sql, type TenantTransaction } from "@km/foundation";
import { IdentityError, string } from "../identity/security.js";
import { audit } from "../identity/sessions.js";

// The operator asks and follows. The maintenance service does the work, and
// nothing here shows what is inside a backup.
export async function backups(
  tx: TenantTransaction,
  tenant: string,
  actor: string,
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
  throw new IdentityError(404);
}
