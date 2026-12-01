import { sql } from "@km/foundation";
import { localMember, requireEnrollment, requirePermission } from "../identity/policy.js";
import { IdentityError, id, string } from "../identity/security.js";
import { audit, type Sessions } from "../identity/sessions.js";

export function platformOperator(policy: string, tenant: string, member: string) {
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
    if (path.startsWith("/v1/platform/")) {
      if (!member.stepped_up || !platformOperator(
        process.env.KM_PLATFORM_OPERATORS ?? "", tenant, member.id,
      )) throw new IdentityError(403);
      if (path === "/v1/platform/tenants" && method === "GET") {
        const cursor = query.get("after");
        const { rows } = await sql<{ tenant_id: string }>`select * from km.control_tenants(${cursor ? id(cursor) : null}::uuid)`.execute(tx);
        await audit(tx, tenant, member.id, "platform.tenants.read");
        return { tenants: rows.slice(0, 50), next: rows.length > 50 ? rows[49]?.tenant_id : null };
      }
      const lifecycle = /^\/v1\/platform\/tenants\/([^/]+)\/lifecycle$/.exec(path);
      if (method === "PATCH" && lifecycle) {
        const target = id(lifecycle[1]);
        if (target === tenant) throw new IdentityError(409);
        if (body.state !== "active" && body.state !== "suspended") throw new IdentityError(400);
        const { rows } = await sql<{ changed: boolean }>`select km.control_lifecycle(
          ${target}::uuid,${body.state},${member.id}::uuid) changed`.execute(tx);
        if (!rows[0]?.changed) throw new IdentityError(409);
        await audit(tx, tenant, member.id, "platform.tenant." + body.state, "success", target);
        return { state: body.state };
      }
    }
    if (path === "/v1/organization/branding") {
      if (method === "GET") {
        return (
          await sql`select o.name,coalesce(b.label,o.name) label,coalesce(b.accent,'#344454') accent
            from km.organizations o left join km.organization_branding b using (tenant_id)
            where o.tenant_id=${tenant}`.execute(tx)
        ).rows[0];
      }
      if (method === "PATCH") {
        await requirePermission(tx, tenant, actor, "identity.policy.manage", true);
        const label = string(body.label, 80);
        const accent = string(body.accent, 7);
        if (!/^#[a-f0-9]{6}$/i.test(accent)) throw new IdentityError(400);
        await sql`insert into km.organization_branding(tenant_id,label,accent)
          values(${tenant},${label},${accent}) on conflict(tenant_id) do update
          set label=excluded.label,accent=excluded.accent`.execute(tx);
        await audit(tx, tenant, member.id, "organization.branding.change", "success", tenant);
        return { label, accent };
      }
    }
    throw new IdentityError(404);
  });
}
