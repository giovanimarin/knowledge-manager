import {
  companyBilling,
  companyStanding,
  platformBilling,
} from "../billing/billing.js";
import { restores } from "./restores.js";
import { backups } from "./backups.js";
import { randomUUID } from "node:crypto";
import { connectedProviders, sql } from "@km/foundation";
import {
  localMember,
  requireStepUp,
  requireEnrollment,
  requirePermission,
} from "../identity/policy.js";
import {
  IdentityError,
  digest,
  email,
  id,
  seal,
  string,
  token,
  unseal,
} from "../identity/security.js";
import { audit, type Sessions } from "../identity/sessions.js";
import { localModels } from "../knowledge/local-ai.js";

export function platformOperator(
  policy: string,
  tenant: string,
  member: string,
) {
  return policy.split(/\s*,\s*/).includes(tenant + "/" + member);
}

export function control(
  sessions: Sessions,
  auth: unknown,
  method: string,
  path: string,
  body: Record<string, unknown>,
  query: URLSearchParams,
) {
  return sessions.withActor(auth, async (tx, tenant, actor) => {
    const member = localMember(actor);
    requireEnrollment(actor);
    if (
      path.startsWith("/v1/platform/") ||
      path === "/v1/trials" ||
      path === "/v1/tenant-provisioning"
    ) {
      if (
        !platformOperator(
          process.env.KM_PLATFORM_OPERATORS ?? "",
          tenant,
          member.id,
        )
      )
        throw new IdentityError(403);
      requireStepUp(member);
      if (/^\/v1\/platform\/restores(\/|$)/.test(path))
        return restores(tx, tenant, member.id, method, path, body);
      if (/^\/v1\/platform\/backups(\/|$)/.test(path))
        return backups(
          tx,
          tenant,
          member.id,
          member.session_id,
          method,
          path,
          body,
        );
      const billed = await platformBilling(
        tx,
        tenant,
        member.id,
        method,
        path,
        body,
      );
      if (billed !== undefined) return billed;
      if (
        method === "POST" &&
        (path === "/v1/trials" || path === "/v1/tenant-provisioning")
      ) {
        const request = id(body.requestId);
        const name = string(body.name, 160);
        const address = email(body.email);
        const owner = string(body.owner, 160);
        const plan = path === "/v1/trials" ? "trial" : "standard";
        if (body.termsRevision !== "v1") throw new IdentityError(400);
        const test = body.test === true;
        const chosen = body.plan == null ? null : id(body.plan);
        if (chosen && plan === "trial") throw new IdentityError(400);
        const organization = randomUUID();
        const principal = tenant + "/" + member.id;
        const invitation = token(organization, "i");
        const purpose = "control-provision:" + principal + ":" + request;
        const encrypted = await seal(invitation, purpose);
        const { rows } = await sql<{
          result: { tenant: string; invitation: string } | null;
        }>`select km.control_provision_as(
          ${principal},${request}::uuid,${digest(JSON.stringify([name, address, owner, plan, "v1", ...(test || chosen ? [test, chosen] : [])]))},
          ${organization}::uuid,${name},${address},${owner},${plan},'v1',
          ${digest(invitation)},${encrypted},${test},${chosen}::uuid) result`.execute(
          tx,
        );
        const result = rows[0]?.result;
        if (!result) throw new IdentityError(409);
        await audit(
          tx,
          tenant,
          member.id,
          "platform.tenant.provision",
          "success",
          result.tenant,
        );
        return {
          tenant: result.tenant,
          proof: await unseal(result.invitation, purpose),
          plan,
        };
      }
      if (path === "/v1/platform/audit" && method === "GET") {
        const { rows } =
          await sql`select id,action,outcome,resource_id,occurred_at
            from km.identity_audit where tenant_id=${tenant} and actor_id=${member.id}
            and action like 'platform.%' order by occurred_at desc,id limit 100`.execute(
            tx,
          );
        return rows;
      }
      if (path === "/v1/platform/tenants" && method === "GET") {
        const cursor = query.get("after");
        const { rows } = await sql<{
          tenant_id: string;
        }>`select * from km.control_tenants(${cursor ? id(cursor) : null}::uuid)`.execute(
          tx,
        );
        await audit(tx, tenant, member.id, "platform.tenants.read");
        return {
          tenants: rows.slice(0, 50),
          next: rows.length > 50 ? rows[49]?.tenant_id : null,
        };
      }
      if (path === "/v1/platform/local-ai" && method === "GET") {
        const { rows } =
          await sql`select * from km.control_local_ai_overview()`.execute(tx);
        const { state, models } = await localModels();
        return { ollama: state, models, tenants: rows };
      }
      const localAi = /^\/v1\/platform\/tenants\/([^/]+)\/local-ai$/.exec(path);
      if (method === "PUT" && localAi) {
        const target = id(localAi[1]);
        if (typeof body.enabled !== "boolean") throw new IdentityError(400);
        const model = body.enabled ? string(body.model, 150) : null;
        if (model) {
          const available = await localModels();
          if (available.state !== "ready")
            throw new IdentityError(
              409,
              `local_ai_${available.state}` as const,
            );
          if (!available.models.includes(model)) throw new IdentityError(400);
        }
        const { rows } = await sql<{
          request: string | null;
        }>`select km.control_local_ai(${target}::uuid,${body.enabled},${model}) request`.execute(
          tx,
        );
        if (body.enabled && !rows[0]?.request) throw new IdentityError(409);
        await audit(
          tx,
          tenant,
          member.id,
          "platform.tenant.local-ai-" + (body.enabled ? "on" : "off"),
          "success",
          target,
        );
        return { enabled: body.enabled, model };
      }
      if (path === "/v1/platform/connectors" && method === "GET") {
        const { rows } =
          await sql`select * from km.control_source_overview()`.execute(tx);
        return { connectors: connectedProviders, releases: rows };
      }
      const connector =
        /^\/v1\/platform\/tenants\/([^/]+)\/connectors\/([^/]+)$/.exec(path);
      if (method === "PUT" && connector) {
        const target = id(connector[1]);
        const provider = connectedProviders.find(
          (name) => name === connector[2],
        );
        if (!provider) throw new IdentityError(404);
        if (typeof body.enabled !== "boolean") throw new IdentityError(400);
        const { rows } = await sql<{
          enabled: boolean | null;
        }>`select km.control_source_release(${target}::uuid,${provider},${body.enabled}) enabled`.execute(
          tx,
        );
        if (rows[0]?.enabled !== body.enabled) throw new IdentityError(409);
        await audit(
          tx,
          tenant,
          member.id,
          "platform.tenant.connector-" + (body.enabled ? "on" : "off"),
          "success",
          target,
        );
        return { provider, enabled: body.enabled };
      }
      const quota = /^\/v1\/platform\/tenants\/([^/]+)\/quotas$/.exec(path);
      if (method === "PATCH" && quota) {
        const target = id(quota[1]);
        const { memberLimit, storageBytes } = body;
        if (
          typeof memberLimit !== "number" ||
          !Number.isInteger(memberLimit) ||
          memberLimit < 1 ||
          memberLimit > 10000 ||
          typeof storageBytes !== "number" ||
          !Number.isSafeInteger(storageBytes) ||
          storageBytes < 1048576 ||
          storageBytes > 107374182400
        )
          throw new IdentityError(400);
        const { rows } = await sql<{
          changed: boolean;
        }>`select km.control_quota(
          ${target}::uuid,${memberLimit}::integer,${storageBytes}::bigint
        ) changed`.execute(tx);
        if (!rows[0]?.changed) throw new IdentityError(409);
        await audit(
          tx,
          tenant,
          member.id,
          "platform.tenant.quotas",
          "success",
          target,
        );
        return { memberLimit, storageBytes };
      }
      const flags = /^\/v1\/platform\/tenants\/([^/]+)\/flags$/.exec(path);
      if (method === "PATCH" && flags) {
        const target = id(flags[1]);
        const { onboardingGuide } = body;
        if (typeof onboardingGuide !== "boolean") throw new IdentityError(400);
        const { rows } = await sql<{
          changed: boolean;
        }>`select km.control_onboarding_guide(
          ${target}::uuid,${onboardingGuide}
        ) changed`.execute(tx);
        if (!rows[0]?.changed) throw new IdentityError(409);
        await audit(
          tx,
          tenant,
          member.id,
          "platform.tenant.flags",
          "success",
          target,
        );
        return { onboardingGuide };
      }
      const conversion =
        /^\/v1\/platform\/tenants\/([^/]+)\/trial-conversion$/.exec(path);
      if (method === "POST" && conversion) {
        const target = id(conversion[1]);
        const { rows } = await sql<{
          changed: boolean;
        }>`select km.control_convert_trial(${target}::uuid) changed`.execute(
          tx,
        );
        if (!rows[0]?.changed) throw new IdentityError(409);
        await audit(
          tx,
          tenant,
          member.id,
          "platform.tenant.trial-converted",
          "success",
          target,
        );
        return { plan: "standard" };
      }
      const lifecycle = /^\/v1\/platform\/tenants\/([^/]+)\/lifecycle$/.exec(
        path,
      );
      if (method === "PATCH" && lifecycle) {
        const target = id(lifecycle[1]);
        if (target === tenant) throw new IdentityError(409);
        if (body.state !== "active" && body.state !== "suspended")
          throw new IdentityError(400);
        const { rows } = await sql<{
          changed: boolean;
        }>`select km.control_lifecycle(
          ${target}::uuid,${body.state},${member.id}::uuid) changed`.execute(
          tx,
        );
        if (!rows[0]?.changed)
          throw new IdentityError(
            409,
            body.state === "active" ? "late_payment" : undefined,
          );
        await audit(
          tx,
          tenant,
          member.id,
          "platform.tenant." + body.state,
          "success",
          target,
        );
        return { state: body.state };
      }
    }
    if (path === "/v1/organization/features" && method === "GET") {
      const { rows } = await sql<{ onboarding_guide: boolean }>`
        select onboarding_guide from km.organization_features
        where tenant_id=${tenant}`.execute(tx);
      return { onboardingGuide: rows[0]?.onboarding_guide ?? true };
    }
    if (path === "/v1/organization/entitlements" && method === "GET") {
      const { rows } =
        await sql`select e.plan,e.expires_at,e.member_limit,e.storage_bytes,e.credit_cents,
          ((e.credit_cents::bigint * 1000000 - coalesce(c.reserved_microcents,0))/1000000)::integer credit_remaining_cents
        from km.tenant_entitlements e left join km.trial_model_credit c using(tenant_id)
        where e.tenant_id=${tenant}`.execute(tx);
      return rows[0] ?? null;
    }
    if (path === "/v1/organization/standing" && method === "GET")
      return companyStanding(tx, tenant, actor);
    if (path === "/v1/organization/billing" && method === "GET")
      return companyBilling(tx, tenant, actor);
    if (path === "/v1/organization/branding") {
      if (method === "GET") {
        return (
          await sql`select o.name,coalesce(b.label,o.name) label,coalesce(b.accent,'#344454') accent,o.is_test test
            from km.organizations o left join km.organization_branding b using (tenant_id)
            where o.tenant_id=${tenant}`.execute(tx)
        ).rows[0];
      }
      if (method === "PATCH") {
        await requirePermission(
          tx,
          tenant,
          actor,
          "identity.policy.manage",
          true,
        );
        const label = string(body.label, 80);
        const accent = string(body.accent, 7);
        if (!/^#[a-f0-9]{6}$/i.test(accent)) throw new IdentityError(400);
        await sql`insert into km.organization_branding(tenant_id,label,accent)
          values(${tenant},${label},${accent}) on conflict(tenant_id) do update
          set label=excluded.label,accent=excluded.accent`.execute(tx);
        await audit(
          tx,
          tenant,
          member.id,
          "organization.branding.change",
          "success",
          tenant,
        );
        return { label, accent };
      }
    }
    throw new IdentityError(404);
  });
}
