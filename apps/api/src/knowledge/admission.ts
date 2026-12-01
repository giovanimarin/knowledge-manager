import { sql, type TenantTransaction } from "@km/foundation";
import { IdentityError } from "../identity/security.js";

type SettleTrial = (actualUnits: number) => Promise<void>;

export type ReserveBudget = (
  units: number,
  limit: number,
) => Promise<void | SettleTrial>;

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
      if (!result.rows.length) return { allowed: false };
      await sql`select pg_advisory_xact_lock(71189039,hashtext(${tenant}))`.execute(
        tx,
      );
      const { rows } = await sql<{ plan: string }>`
        select plan from km.tenant_entitlements where tenant_id=${tenant}`.execute(
        tx,
      );
      if (rows[0]?.plan !== "trial") return { allowed: true };
      const configuredRate = process.env.KM_TRIAL_MODEL_MICROCENTS_PER_UNIT;
      if (!configuredRate || !/^[1-9][0-9]{0,8}$/.test(configuredRate))
        throw new IdentityError(503);
      const rate = BigInt(configuredRate);
      const estimate = rate * BigInt(units);
      const reserved = await sql`
        insert into km.trial_model_credit (tenant_id,reserved_microcents)
        select tenant_id,${estimate}::bigint from km.tenant_entitlements
        where tenant_id=${tenant} and plan='trial' and expires_at>clock_timestamp()
        and ${estimate}::bigint <= credit_cents::bigint * 1000000
        on conflict (tenant_id) do update set
          reserved_microcents=trial_model_credit.reserved_microcents+excluded.reserved_microcents
        where trial_model_credit.reserved_microcents+excluded.reserved_microcents <=
          (select credit_cents::bigint * 1000000 from km.tenant_entitlements
           where tenant_id=${tenant})
        returning reserved_microcents`.execute(tx);
      if (!reserved.rows.length) throw new IdentityError(429);
      return { allowed: true, rate, estimate };
    });
    if (!allowed.allowed) throw new IdentityError(429);
    const { rate, estimate } = allowed;
    if (rate === undefined || estimate === undefined) return;
    let settled: Promise<void> | undefined;
    return (actualUnits) => {
      if (!Number.isSafeInteger(actualUnits) || actualUnits < 0)
        throw new IdentityError(502);
      const actual = rate * BigInt(actualUnits);
      if (actual > estimate) throw new IdentityError(429);
      settled ??= database.inTenant(tenant, async (tx) => {
        await sql`update km.trial_model_credit
          set reserved_microcents=reserved_microcents-${estimate - actual}::bigint
          where tenant_id=${tenant}`.execute(tx);
      });
      return settled;
    };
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
