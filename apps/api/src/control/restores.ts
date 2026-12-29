import { sql, type TenantTransaction } from "@km/foundation";
import { id, IdentityError, string } from "../identity/security.js";
import { audit } from "../identity/sessions.js";

// The operator takes a company back to a backup, by its name and in numbers.
// Nothing here shows what the company has.
export async function restores(
  tx: TenantTransaction,
  tenant: string,
  actor: string,
  method: string,
  path: string,
  body: Record<string, unknown>,
) {
  if (path === "/v1/platform/restores" && method === "GET") {
    const { rows } = await sql<{
      overview: Record<string, unknown>;
    }>`select km.control_restores() overview`.execute(tx);
    return rows[0]?.overview;
  }
  if (path === "/v1/platform/restores/preview" && method === "POST") {
    const { rows } = await sql<{
      preview: Record<string, unknown> | null;
    }>`select km.control_restore_preview(${id(body.company)},${id(body.backup)}) preview`.execute(
      tx,
    );
    if (!rows[0]?.preview) throw new IdentityError(404);
    return rows[0].preview;
  }
  const undo = /^\/v1\/platform\/restores\/([^/]+)\/undo$/.exec(path);
  if (method === "POST" && (undo || path === "/v1/platform/restores")) {
    const { rows } = await sql<{
      job: string | null;
    }>`select km.control_restore_request(
        ${undo ? null : id(body.company)},${undo ? null : id(body.backup)},
        ${string(body.name)},${undo ? id(undo[1]) : null}) job`.execute(tx);
    const job = rows[0]?.job;
    if (!job) throw new IdentityError(409, "restore_refused");
    await audit(
      tx,
      tenant,
      actor,
      "platform.restore." + (undo ? "undo" : "request"),
      "success",
      job,
    );
    return { job };
  }
  throw new IdentityError(404);
}
