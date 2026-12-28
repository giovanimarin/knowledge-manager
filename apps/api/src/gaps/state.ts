import { sql } from "@km/foundation";

export type GapState =
  "open" | "review" | "returned" | "answered" | "dismissed";

const live = sql`exists(select from km.editor_publications p
  join km.wiki_pages w on (w.tenant_id,w.id)=(p.tenant_id,p.page_id) and w.deleted_batch is null
  where (p.tenant_id,p.page_id)=(g.tenant_id,g.page_id) and p.withdrawn_at is null
    and (p.expires_at is null or p.expires_at>now()))`;
const written = sql`exists(select from km.wiki_pages w
  where (w.tenant_id,w.id)=(g.tenant_id,g.page_id) and w.deleted_batch is null)`;

// Both expect km.knowledge_gaps as g.
export const gapState = sql<GapState>`case when g.dismissed_at is not null then 'dismissed'
  when ${live} then 'answered' when ${written} and g.returned_note is not null then 'returned'
  when ${written} then 'review' else 'open' end`;
export const waiting = sql`(g.dismissed_at is null and not ${live})`;
