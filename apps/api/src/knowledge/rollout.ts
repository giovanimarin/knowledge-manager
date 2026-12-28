import { listedAiTenants, synthetic } from "@km/foundation";
import type { Provider } from "./remote-model.js";

export { localAiTenants } from "@km/foundation";

export function modelReleased(
  listed: ReadonlySet<string>,
  disposable: boolean,
  tenant: string,
  provider: Provider,
  webChat: boolean,
) {
  return disposable || (provider === "ollama" && webChat && listed.has(tenant));
}

// Tests, evaluation, activation and answers all go through this rule.
export function modelAllowed(
  tenant: string,
  provider: Provider = "ollama",
  webChat = true,
) {
  return modelReleased(listedAiTenants, synthetic, tenant, provider, webChat);
}
