import { sql, type TenantTransaction } from "@km/foundation";
import { recordNotification } from "../channels/notifications.js";

export async function askers(
  tx: TenantTransaction,
  tenant: string,
  gap: string,
) {
  const { rows } = await sql<{ member_id: string }>`select distinct member_id
    from km.knowledge_gap_questions where tenant_id=${tenant} and gap_id=${gap}`.execute(
    tx,
  );
  return rows.map(({ member_id }) => member_id);
}

// Tells who asked that the document with the answer was published, wherever it
// was published from. The notice is only shown to who can read the document.
export async function announceAnswer(
  tx: TenantTransaction,
  tenant: string,
  page: string,
) {
  const gap = (
    await sql<{ id: string }>`select id from km.knowledge_gaps
      where tenant_id=${tenant} and page_id=${page} and dismissed_at is null`.execute(
      tx,
    )
  ).rows[0];
  if (!gap) return;
  await sql`update km.knowledge_gaps set returned_note=null
    where tenant_id=${tenant} and id=${gap.id}`.execute(tx);
  for (const member of await askers(tx, tenant, gap.id))
    await recordNotification(tx, tenant, member, {
      key: "gap-answered:" + gap.id,
      category: "gap",
      critical: false,
      resource: page,
    });
}
