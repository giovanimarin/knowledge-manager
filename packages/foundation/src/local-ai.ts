import { synthetic } from "./connector-rollout.js";

const organization = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

// The operator lists each organization. Any malformed entry empties the list.
export function localAiTenants(value: string | undefined) {
  const entries = (value ?? "").split(",").filter((entry) => entry !== "");
  return new Set(
    entries.every((entry) => organization.test(entry)) ? entries : [],
  );
}

export const listedAiTenants = localAiTenants(process.env.KM_AI_LOCAL_TENANTS);

// The bridge to the model of this machine belongs to the listed organizations,
// for search as well as for answers.
export const embeddingReleased = (
  tenant: string,
  listed: ReadonlySet<string> = listedAiTenants,
  socket = process.env.KM_INGEST_EMBED_SOCKET,
  disposable = synthetic,
) => disposable || !socket?.startsWith("/km-ai/") || listed.has(tenant);
