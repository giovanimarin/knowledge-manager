import { sql, type TenantTransaction } from "@km/foundation";
import { assess, requirePermission } from "../identity/policy.js";
import { id, IdentityError, string } from "../identity/security.js";
import { audit, type Actor } from "../identity/sessions.js";
import { simulatedPayments, type PaymentAnswer } from "./payment.js";

const whole = (value: unknown, least: number, most: number) => {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    value < least ||
    value > most
  )
    throw new IdentityError(400);
  return value;
};
const date = (value: unknown) => {
  const text = string(value, 10);
  const parsed = new Date(text + "T00:00:00Z");
  if (
    Number.isNaN(parsed.getTime()) ||
    parsed.toISOString().slice(0, 10) !== text
  )
    throw new IdentityError(400);
  return text;
};

// Plans and simulated invoices. Only the operator comes here, already checked.
export async function platformBilling(
  tx: TenantTransaction,
  tenant: string,
  operator: string,
  method: string,
  path: string,
  body: Record<string, unknown>,
) {
  const record = (action: string, target: string) =>
    audit(tx, tenant, operator, "platform." + action, "success", target);
  if (path === "/v1/platform/billing" && method === "GET") {
    const { rows } = await sql<{
      overview: Record<string, unknown>;
    }>`select km.control_billing() overview`.execute(tx);
    const { rows: standing } = await sql<{
      standing: Record<string, unknown>;
    }>`select km.control_billing_standing() standing`.execute(tx);
    return { ...rows[0]?.overview, ...standing[0]?.standing };
  }
  if (path === "/v1/platform/billing/rules" && method === "PUT") {
    const days = [
      body.notice,
      body.secondNotice,
      body.aiPaused,
      body.readOnly,
      body.suspended,
    ].map((value) => whole(value, 1, 365));
    if (days.some((value, index) => index && value <= days[index - 1]!))
      throw new IdentityError(400);
    await sql`select km.control_billing_rules(${sql.join(days.map((value) => sql`${value}::integer`))})`.execute(
      tx,
    );
    await record("billing.rules", tenant);
    return { saved: true };
  }
  const clock =
    /^\/v1\/platform\/tenants\/([^/]+)\/(simulated-days|late-payment)$/.exec(
      path,
    );
  if (clock && method === "POST") {
    const target = id(clock[1]);
    const days = clock[2] === "late-payment" ? null : whole(body.days, 1, 366);
    const { rows } = await sql<{
      stage: string | null;
    }>`select km.control_billing_clock(${target}::uuid,${days}::integer) stage`.execute(
      tx,
    );
    if (!rows[0]?.stage) throw new IdentityError(409, "clock_refused");
    await record("billing.clock", target);
    return { stage: rows[0].stage };
  }
  const plan = /^\/v1\/platform\/billing\/plans\/([^/]+)$/.exec(path);
  if (plan && method === "PUT") {
    const target = id(plan[1]);
    const { rows } = await sql<{ saved: boolean }>`select km.control_plan(
        ${target}::uuid,${string(body.name, 80)},${whole(body.memberLimit, 1, 10000)}::integer,
        ${whole(body.storageBytes, 1048576, 107374182400)}::bigint,
        ${whole(body.cents, 1, 100000000)}::integer,${date(body.startsOn)}::date) saved`.execute(
      tx,
    );
    if (!rows[0]?.saved) throw new IdentityError(409, "plan_refused");
    await record("billing.plan", target);
    return { id: target };
  }
  const company =
    /^\/v1\/platform\/tenants\/([^/]+)\/(plan|invoices)(?:\/([^/]+)\/payments)?$/.exec(
      path,
    );
  if (!company) return undefined;
  const target = id(company[1]);
  if (company[2] === "plan" && !company[3] && method === "PUT") {
    if (typeof body.confirmed !== "boolean") throw new IdentityError(400);
    const { rows } = await sql<{
      result: { changed: boolean } | null;
    }>`select km.control_subscribe(${target}::uuid,${id(body.plan)}::uuid,${body.confirmed}) result`.execute(
      tx,
    );
    if (!rows[0]?.result) throw new IdentityError(404);
    if (rows[0].result.changed) await record("billing.subscribe", target);
    return rows[0].result;
  }
  if (company[2] === "invoices" && !company[3] && method === "POST") {
    const { rows } = await sql<{ invoice: string | null }>`
      select km.control_invoice(${target}::uuid,${id(body.request)}::uuid,${date(body.dueOn)}::date) invoice`.execute(
      tx,
    );
    if (!rows[0]?.invoice) throw new IdentityError(409, "invoice_refused");
    await record("billing.invoice", target);
    return { id: rows[0].invoice };
  }
  if (company[2] === "invoices" && company[3] && method === "POST") {
    const invoice = id(company[3]);
    const key = id(body.request);
    const wanted = (["approved", "declined", "pending"] as const).find(
      (answer) => answer === body.answer,
    );
    if (!wanted) throw new IdentityError(400);
    const provider = simulatedPayments(wanted);
    const answer = await provider.charge({ key, invoice });
    const { rows } = await sql<{ state: PaymentAnswer | null }>`
      select km.control_payment(${target}::uuid,${invoice}::uuid,${key}::uuid,${provider.name},${answer}) state`.execute(
      tx,
    );
    if (!rows[0]?.state) throw new IdentityError(409, "payment_refused");
    await record("billing.payment", target);
    return { state: rows[0].state };
  }
  return undefined;
}

// What the company sees of itself. The rows are the ones of this session.
export async function companyBilling(
  tx: TenantTransaction,
  tenant: string,
  actor: Actor,
) {
  await requirePermission(tx, tenant, actor, "billing.read");
  const { rows } = await sql<{
    plan: Record<string, unknown>;
  }>`select km.company_plan() plan`.execute(tx);
  const { rows: usage } = await sql<{ questions: string }>`
    select coalesce(sum(requests),0) questions from km.knowledge_usage_daily
    where tenant_id=${tenant} and operation='answer' and day>=date_trunc('month',now() at time zone 'America/Sao_Paulo')`.execute(
    tx,
  );
  const { rows: invoices } = await sql`
    select i.id,i.number,i.period_start::text,i.period_end::text,i.items,i.total_cents,i.due_on::text,i.issued_at,i.paid_at,
      (select p.state from km.billing_payments p where (p.tenant_id,p.invoice_id)=(i.tenant_id,i.id)
        order by p.created_at desc limit 1) payment
    from km.billing_invoices i where i.tenant_id=${tenant} order by i.number desc`.execute(
    tx,
  );
  return {
    ...rows[0]?.plan,
    questions: Number(usage[0]?.questions ?? 0),
    invoices,
  };
}

// Everyone learns what stopped. The next date goes only to who can solve it.
export async function companyStanding(
  tx: TenantTransaction,
  tenant: string,
  actor: Actor,
) {
  const { rows } = await sql<{
    standing: { stage: string; next: string | null; next_on: string | null };
  }>`select km.company_standing() standing`.execute(tx);
  const standing = rows[0]!.standing;
  if (actor.kind !== "member") return { stage: standing.stage };
  const billing = await mayReadBilling(tx, tenant, actor.member);
  if (billing || actor.member.admin) return { ...standing, solves: true };
  return {
    stage: ["ai_paused", "read_only"].includes(standing.stage)
      ? standing.stage
      : "none",
  };
}

// Whether the area appears. Reading it may still ask for the code.
export async function mayReadBilling(
  tx: TenantTransaction,
  tenant: string,
  member: Extract<Actor, { kind: "member" }>["member"],
) {
  try {
    return await assess(
      tx,
      tenant,
      { kind: "member", member: { ...member, stepped_up: true } },
      {
        action: "billing.read",
        resource: null,
        channel: "web",
        purpose: "default",
        external: false,
      },
    );
  } catch (error) {
    if (error instanceof IdentityError) return false;
    throw error;
  }
}
