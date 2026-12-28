import { currentEmbedding, sql } from "@km/foundation";
import type { EditorStore } from "../editor/store.js";
import { reserveGenerationSlot } from "../knowledge/admission.js";
import { whileAuthorized } from "../knowledge/authorized.js";
import { activeConfiguration } from "../knowledge/config.js";
import { sameQuestion } from "../knowledge/model.js";
import { recordKnowledgeUsage } from "../knowledge/usage.js";
import { waiting } from "./state.js";

// Below this the questions are about other things. Above it they may still ask
// for different answers, so closeness never decides alone.
export const close = 0.5;
const compared = 3;
const patience = 20000;

export const plain = (text: string) =>
  text
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();

export async function meaning(store: EditorStore, question: string) {
  try {
    const embedding = await currentEmbedding(store.tx);
    return {
      profile: embedding.profile,
      vector: "[" + (await embedding.vector(question)).join(",") + "]",
    };
  } catch {
    // Without it the question is still sent, on its own.
    return { profile: null, vector: null };
  }
}
export type Meaning = Awaited<ReturnType<typeof meaning>>;

// Finds a waiting question of the same space that the same answer serves. The
// person who asks is never told about it.
export async function findSimilar(
  store: EditorStore,
  allowed: () => Promise<boolean>,
  space: string,
  question: string,
  { profile, vector }: Meaning,
): Promise<string | null> {
  const started = performance.now();
  const { rows } = await sql<{
    gap_id: string;
    content: string;
    similarity: number;
  }>`select q.gap_id,q.content,case when q.profile=${profile}
      then 1-(q.embedding <=> ${vector}::public.vector) else 0 end similarity
    from km.knowledge_gap_questions q join km.knowledge_gaps g on (g.tenant_id,g.id)=(q.tenant_id,q.gap_id)
    where g.tenant_id=${store.tenant} and g.space_id=${space} and ${waiting}
    order by similarity desc,q.created_at limit 500`.execute(store.tx);
  const equal = rows.find(({ content }) => plain(content) === plain(question));
  if (equal) return equal.gap_id;
  const candidates = rows
    .filter(
      ({ gap_id, similarity }, index) =>
        similarity >= close &&
        rows.findIndex((row) => row.gap_id === gap_id) === index,
    )
    .slice(0, compared);
  if (!candidates.length) return null;
  const { model } = await activeConfiguration(store, space, {}, null, true);
  if (model?.provider !== "ollama") return null;
  try {
    await reserveGenerationSlot(store.tx, store.tenant, true);
  } catch {
    return null;
  }
  const deadline = AbortSignal.timeout(patience);
  const usage = { input: 0, output: 0 };
  let found: string | null = null;
  for (const { gap_id, content } of candidates) {
    const verdict = await whileAuthorized(allowed, (cancellation) =>
      sameQuestion(
        store.tenant,
        model,
        question,
        content,
        AbortSignal.any([cancellation, deadline]),
      ),
    );
    // A slow or failed model leaves the question on its own.
    if (!verdict) break;
    usage.input += verdict.usage.input;
    usage.output += verdict.usage.output;
    if (verdict.same) {
      found = gap_id;
      break;
    }
  }
  await recordKnowledgeUsage(store, "grouping", started, usage, model.id);
  return found;
}
