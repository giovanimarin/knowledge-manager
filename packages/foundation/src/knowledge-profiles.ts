import { sql } from "kysely";
import type { TenantTransaction } from "./index.js";
import { configuredEmbedding } from "./knowledge-embedding.js";
import { embeddingReleased } from "./local-ai.js";
import { embed } from "./lexical-embedding.js";

const available = new Map<string, ReturnType<typeof configuredEmbedding>>();
const fallback = configuredEmbedding();
if (fallback.model) available.set(fallback.model, fallback);
const catalog: unknown = JSON.parse(
  process.env.KM_INGEST_EMBED_CATALOG || "{}",
);
if (typeof catalog !== "object" || catalog === null || Array.isArray(catalog))
  throw new Error("Invalid semantic model catalog");
for (const [alias, entry] of Object.entries(catalog)) {
  if (
    !entry ||
    typeof entry.model !== "string" ||
    !Number.isInteger(entry.dimension) ||
    alias.length > 150 ||
    available.has(alias)
  )
    throw new Error("Invalid semantic model catalog entry");
  const configured = configuredEmbedding({
    ...process.env,
    KM_INGEST_EMBED_MODEL: entry.model,
    KM_INGEST_EMBED_DIMENSION: String(entry.dimension),
  });
  if (!configured.model) throw new Error("Semantic model endpoint unavailable");
  available.set(alias, configured);
}
export type Profile = {
  version: number;
  model: string;
  dimension: number;
};

export async function currentEmbedding(tx: TenantTransaction) {
  const profile = (
    await sql<
      Profile & { tenant_id: string }
    >`select tenant_id,version,model,dimension from km.ingest_profiles where state='active'`.execute(
      tx,
    )
  ).rows[0];
  if (!profile)
    return {
      profile: "local-lexical-v1",
      vector: async (content: string) => embed(content),
    };
  return selectEmbedding(tx, profile, profile.tenant_id);
}

export async function selectEmbedding(
  tx: TenantTransaction,
  profile: Profile,
  tenant: string,
) {
  if (!(await embeddingReleased(tx, tenant)))
    throw new Error("Semantic model not released for this organization");
  const semantic = available.get(profile.model);
  if (!semantic || semantic.dimension !== profile.dimension)
    throw new Error("Configured semantic model does not match profile");
  return { profile: "tenant-v" + profile.version, vector: semantic.vector };
}
