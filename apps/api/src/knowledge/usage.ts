import { sql } from "@km/foundation";
import type { EditorStore } from "../editor/store.js";
import { requirePermission } from "../identity/policy.js";
import type { Selection } from "./model.js";

export async function recordKnowledgeUsage(
  store: EditorStore,
  operation: "search" | "answer",
  started: number,
  usage?: Selection["usage"],
) {
  await sql`insert into km.knowledge_usage_daily
    (tenant_id,day,operation,requests,cache_hits,model_calls,input_tokens,output_tokens,latency_ms)
    values (${store.tenant},(clock_timestamp() at time zone 'UTC')::date,${operation},1,
       ${usage?.cacheHit ? 1 : 0},${usage && !usage.cacheHit ? 1 : 0},
       ${usage?.input ?? 0},${usage?.output ?? 0},${Math.round(performance.now() - started)})
    on conflict (tenant_id,day,operation) do update set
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
  return (
    await sql`select day,operation,requests,cache_hits,model_calls,input_tokens,output_tokens,latency_ms
    from km.knowledge_usage_daily where tenant_id=${store.tenant}
    order by day desc,operation limit 62`.execute(store.tx)
  ).rows;
}
