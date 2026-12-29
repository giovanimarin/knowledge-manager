import {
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

// Tests, evaluation, activation and answers all go through this rule.
export function modelAllowed(
  { tx, tenant }: ModelScope,
  provider: Provider = "ollama",
  webChat = true,
) {
  return modelReleased(
    () => localAiReleased(tx, tenant),
    synthetic,
    provider,
    webChat,
  );
}
