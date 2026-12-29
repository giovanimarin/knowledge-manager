import { sql } from "kysely";
import { synthetic } from "./connector-rollout.js";
import type { TenantTransaction } from "./index.js";

// The operator decides on the screen, and each use reads the decision again.
// Anything that cannot be read counts as off.
export async function localAiReleased(tx: TenantTransaction, tenant: string) {
  const { rows } = await sql<{ enabled: boolean }>`
    select enabled from km.local_ai where tenant_id=${tenant}`.execute(tx);
  return rows[0]?.enabled === true;
}

// The bridge to the model of this machine belongs to the released
// organizations, for search as well as for answers.
export const embeddingReleased = async (
  tx: TenantTransaction,
  tenant: string,
  socket = process.env.KM_INGEST_EMBED_SOCKET,
  disposable = synthetic,
) =>
  disposable ||
  !socket?.startsWith("/km-ai/") ||
  (await localAiReleased(tx, tenant));
