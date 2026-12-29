import { IdentityError } from "../identity/security.js";
import {
  sql,
  localAiReleased,
  synthetic,
  type TenantTransaction,
} from "@km/foundation";
import type { Provider } from "./remote-model.js";

export type ModelScope = { tx: TenantTransaction; tenant: string };

export async function modelReleased(
  released: () => Promise<boolean>,
  disposable: boolean,
  provider: Provider,
  webChat: boolean,
) {
  return disposable || (provider === "ollama" && webChat && (await released()));
}

// Late payment stops the answers of a test company, whatever the model.
export async function aiPaused({ tx, tenant }: ModelScope) {
  const { rows } = await sql<{ paused: boolean }>`
    select billing_stage in ('ai_paused','read_only','suspended') paused
    from km.organizations where tenant_id=${tenant}`.execute(tx);
  return rows[0]?.paused !== false;
}
export async function refusePausedAi(scope: ModelScope) {
  if (await aiPaused(scope)) throw new IdentityError(403, "ai_paused");
}

// Tests, evaluation, activation and answers all go through this rule.
export async function modelAllowed(
  { tx, tenant }: ModelScope,
  provider: Provider = "ollama",
  webChat = true,
) {
  // Asked last, so that a model that is off never depends on it.
  const released = await modelReleased(
    () => localAiReleased(tx, tenant),
    synthetic,
    provider,
    webChat,
  );
  return released && !(await aiPaused({ tx, tenant }));
}
