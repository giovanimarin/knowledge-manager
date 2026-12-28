import { synthetic, uuid } from "@km/foundation";
import type { Provider } from "./remote-model.js";

// The operator lists each organization. Any malformed entry empties the list.
export function localAiTenants(value: string | undefined) {
  const entries = (value ?? "").split(",").filter((entry) => entry !== "");
  return new Set(entries.every((entry) => uuid.test(entry)) ? entries : []);
}

export function modelReleased(
  listed: ReadonlySet<string>,
  disposable: boolean,
  tenant: string,
  provider: Provider,
  webChat: boolean,
) {
  return disposable || (provider === "ollama" && webChat && listed.has(tenant));
}

const listed = localAiTenants(process.env.KM_AI_LOCAL_TENANTS);

// Tests, evaluation, activation and answers all go through this rule.
export function modelAllowed(
  tenant: string,
  provider: Provider = "ollama",
  webChat = true,
) {
  return modelReleased(listed, synthetic, tenant, provider, webChat);
}
