import { sql, type TenantTransaction } from "@km/foundation";
import { id, IdentityError } from "../identity/security.js";
import { audit } from "../identity/sessions.js";

export async function deploymentRequests(
  tx: TenantTransaction,
  tenant: string,
  actor: string,
  method: string,
  path: string,
  body: Record<string, unknown>,
) {
  const migration = /^\/v1\/deployments\/([^/]+)\/migrations$/.exec(path);
  const request = /^\/v1\/platform\/deployment-requests\/([^/]+)$/.exec(path);
  if (method === "POST" && (migration || path === "/v1/restore-runs")) {
    const key = id(body.requestId);
    const target = id(body.tenantId);
    const deployment = id(migration ? migration[1] : body.deploymentId);
    const kind = migration ? "migration" : "restore";
    const artifact = migration ? null : id(body.artifactId);
    await sql`insert into km.deployment_requests
      (tenant_id,id,actor_id,kind,target_tenant_id,deployment_id,artifact_id)
      values(${tenant},${key},${actor},${kind},${target},${deployment},${artifact})
      on conflict(tenant_id,id) do nothing`.execute(tx);
    const { rows } = await sql<{ id: string; state: string }>`
      select id,state from km.deployment_requests
      where id=${key} and actor_id=${actor} and kind=${kind}
      and target_tenant_id=${target} and deployment_id=${deployment}
      and artifact_id is not distinct from ${artifact}::uuid`.execute(tx);
    if (!rows[0]) throw new IdentityError(409);
    await audit(
      tx,
      tenant,
      actor,
      "platform.deployment.request",
      "success",
      key,
    );
    return rows[0];
  }
  if (method === "GET" && path === "/v1/platform/deployment-requests") {
    const { rows } = await sql`
      select id,kind,state,requested_at,target_tenant_id,deployment_id
      from km.deployment_requests where actor_id=${actor}
      order by requested_at desc,id limit 50`.execute(tx);
    return rows;
  }
  if (method === "DELETE" && request) {
    const key = id(request[1]);
    const { rows } = await sql`
      update km.deployment_requests set state='cancelled'
      where id=${key} and actor_id=${actor} and state='requested'
      returning id,state`.execute(tx);
    if (!rows[0]) throw new IdentityError(409);
    await audit(
      tx,
      tenant,
      actor,
      "platform.deployment.cancel",
      "success",
      key,
    );
    return rows[0];
  }
  throw new IdentityError(404);
}
