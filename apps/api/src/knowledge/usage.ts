import { sql } from "@km/foundation";
import type { EditorStore } from "../editor/store.js";
import { requirePermission } from "../identity/policy.js";
import { modelEvidenceMode, type Selection } from "./model.js";

export async function recordKnowledgeUsage(
  store: EditorStore,
  operation: "search" | "answer" | "grouping",
  started: number,
  usage?: Selection["usage"],
  modelRevision?: string,
) {
  const mode = usage?.cacheHit
    ? "cache"
    : usage
      ? modelEvidenceMode
      : "no-model";
  await sql`insert into km.knowledge_usage_daily
    (tenant_id,day,operation,evidence_mode,requests,cache_hits,model_calls,input_tokens,output_tokens,latency_ms,model_revision)
    values (${store.tenant},(clock_timestamp() at time zone 'UTC')::date,${operation},${mode},1,
       ${usage?.cacheHit ? 1 : 0},${usage && !usage.cacheHit ? 1 : 0},
       ${usage?.input ?? 0},${usage?.output ?? 0},${Math.round(performance.now() - started)},${modelRevision ?? "00000000-0000-0000-0000-000000000000"})
    on conflict (tenant_id,day,operation,evidence_mode,model_revision) do update set
       requests=knowledge_usage_daily.requests+1,
       cache_hits=knowledge_usage_daily.cache_hits+excluded.cache_hits,
       model_calls=knowledge_usage_daily.model_calls+excluded.model_calls,
       input_tokens=knowledge_usage_daily.input_tokens+excluded.input_tokens,
       output_tokens=knowledge_usage_daily.output_tokens+excluded.output_tokens,
       latency_ms=knowledge_usage_daily.latency_ms+excluded.latency_ms`.execute(
    store.tx,
  );
}

export async function readKnowledgeUsage(store: EditorStore) {
  await requirePermission(
    store.tx,
    store.tenant,
    store.actor,
    "knowledge.govern",
  );
  const { rows } = await sql<
    Record<string, unknown> & { scope: string | null; scope_key: string | null }
  >`select u.day,u.operation,u.evidence_mode,u.requests,u.cache_hits,u.model_calls,u.input_tokens,u.output_tokens,u.latency_ms,
      p.id model_revision,p.provider,p.model,p.scope,p.scope_key
    from km.knowledge_usage_daily u left join km.knowledge_model_profiles p
      on (p.tenant_id,p.id)=(u.tenant_id,u.model_revision)
    where u.tenant_id=${store.tenant}
    order by u.day desc,u.operation,u.evidence_mode,u.model_revision limit 248`.execute(
    store.tx,
  );
  const visible = [];
  for (const { scope, scope_key, ...row } of rows) {
    if (
      scope !== "space" ||
      (scope_key && (await store.can("knowledge.govern", scope_key)))
    )
      visible.push(row);
  }
  return visible;
}
