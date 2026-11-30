import { sql, type TenantTransaction } from "@km/foundation";
import { IdentityError } from "../identity/security.js";

export type ReserveBudget = (units: number, limit: number) => Promise<void>;

type InTenant = <T>(
  tenant: string,
  operation: (tx: TenantTransaction) => Promise<T>,
) => Promise<T>;

export function modelBudget(
  database: { inTenant: InTenant },
  tenant: string,
): ReserveBudget {
  return async (units, limit) => {
    const allowed = await database.inTenant(tenant, async (tx) => {
      const result = await sql`
        insert into km.knowledge_model_budget (tenant_id,day,reserved_units)
        select ${tenant}::uuid,(clock_timestamp() at time zone 'UTC')::date,${units}::bigint
        where ${units}::bigint <= ${limit}::bigint
        on conflict (tenant_id,day) do update
        set reserved_units=knowledge_model_budget.reserved_units+excluded.reserved_units
        where knowledge_model_budget.reserved_units+excluded.reserved_units <= ${limit}::bigint
        returning reserved_units`.execute(tx);
      if (!result.rows.length) {
        await sql`select km.record_channel_notice(m.tenant_id,m.id,
          'budget:'||(clock_timestamp() at time zone 'UTC')::date,'budget',true,null)
          from km.memberships m where m.admin and m.state='active'`.execute(tx);
      }
      return result.rows.length === 1;
    });
    if (!allowed) throw new IdentityError(429);
  };
}

export async function reserveGenerationSlot(
  tx: TenantTransaction,
  tenant: string,
  background = false,
) {
  // Polled or slow evaluations have their own slot and cannot consume capacity for answers.
  const slots = background ? [2] : [0, 1];
  for (const slot of slots) {
    const { rows } = await sql<{ acquired: boolean }>`
      select pg_try_advisory_xact_lock(71189007 + ${slot}::int,hashtext(${tenant})) acquired
    `.execute(tx);
    if (rows[0]?.acquired) return;
  }
  throw new IdentityError(429);
}
