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
  await sql`select km.record_channel_notice(
    ${tenant},${member},${string(event.key, 240)},${event.category},${event.critical},${event.resource ?? null}
  )`.execute(tx);
}
