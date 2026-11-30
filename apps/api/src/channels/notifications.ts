import { randomUUID } from "node:crypto";
import { sql, type TenantTransaction } from "@km/foundation";
import { IdentityError, string } from "../identity/security.js";

export const notificationCategories = [
  "approval",
  "publication",
  "review",
  "expiration",
  "mention",
  "followed",
  "responsibility",
  "gap",
  "sync",
  "security",
  "budget",
];
export async function recordNotification(
  tx: TenantTransaction,
  tenant: string,
  member: string,
  event: {
    key: string;
    category: string;
    critical: boolean;
    resource?: string;
  },
) {
  if (!notificationCategories.includes(event.category))
    throw new IdentityError(400);
  await sql`insert into km.channel_notifications(tenant_id,id,member_id,event_key,category,critical,cadence,available_at,resource_id)
    select m.tenant_id,${randomUUID()},m.id,${string(event.key, 240)},${event.category},${event.critical},
    case when ${event.critical} then 'immediate' else coalesce(p.cadence,'immediate') end,
    case when ${event.critical} then clock_timestamp()
      when p.cadence='daily' then date_trunc('day',clock_timestamp(),'UTC')+interval '24 hours'
      when p.cadence='weekly' then date_trunc('week',clock_timestamp(),'UTC')+interval '168 hours'
      else clock_timestamp() end, ${event.resource ?? null}
    from km.memberships m left join km.notification_preferences p
    on (p.tenant_id,p.member_id,p.category)=(m.tenant_id,m.id,${event.category})
    where m.tenant_id=${tenant} and m.id=${member} and m.state='active'
    and (m.guest_until is null or m.guest_until>now()) and (${event.critical} or coalesce(p.enabled,true))
    on conflict(tenant_id,member_id,event_key) do nothing`.execute(tx);
}
