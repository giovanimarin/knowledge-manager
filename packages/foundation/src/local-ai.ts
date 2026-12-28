import { synthetic } from "./connector-rollout.js";
import { listedTenants } from "./tenant-list.js";

export const localAiTenants = listedTenants;
export const listedAiTenants = localAiTenants(process.env.KM_AI_LOCAL_TENANTS);

// The bridge to the model of this machine belongs to the listed organizations,
// for search as well as for answers.
export const embeddingReleased = (
  tenant: string,
  listed: ReadonlySet<string> = listedAiTenants,
  socket = process.env.KM_INGEST_EMBED_SOCKET,
  disposable = synthetic,
) => disposable || !socket?.startsWith("/km-ai/") || listed.has(tenant);
