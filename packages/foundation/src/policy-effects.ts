import { sql } from "kysely";
import { unhomologatedLineage } from "./connector-rollout.js";
import type { TenantTransaction } from "./index.js";

// Every rule that applies to one identity, action and resource. Access needs an
// allow and no deny. The API and the worker share it, so both decide alike.
export async function policyEffects(
  tx: TenantTransaction,
  tenant: string,
  identity: {
    member: string | null;
    client: string | null;
    steppedUp: boolean;
  },
  request: {
    action: string;
    resource: string | null;
    channel: string;
    purpose: string;
    external: boolean;
    allowedExternalClassifications?: readonly string[];
    // Only to erase: a document whose origin denies access can still be removed.
    ignoreOrigin?: boolean;
  },
) {
  const { member, client, steppedUp } = identity;
  return (
    await sql<{ effect: string }>`
    with recursive groups(id) as (
      select group_id from km.effective_group_members where tenant_id=${tenant} and member_id=${member}
      union select e.parent_id from km.identity_group_edges e join groups g on g.id=e.child_id
      where e.tenant_id=${tenant}
    ), lineage(id, parent_id, classification) as (
      select id,parent_id,classification from km.identity_resources where tenant_id=${tenant} and id=${request.resource}
      union select r.id,r.parent_id,r.classification from km.identity_resources r join lineage l on l.parent_id=r.id
      where r.tenant_id=${tenant}
    ) select g.effect from km.identity_grants g join km.identity_roles r on (g.tenant_id,g.role_id)=(r.tenant_id,r.id)
    where not exists(select 1 from km.ingest_origin_denials d join lineage l on l.id=d.page_id
       where d.tenant_id=${tenant})
    and (${request.ignoreOrigin ?? false} or not ${unhomologatedLineage(tenant, sql`${request.resource}::uuid`)})
    and not exists(select from km.ingest_origin_acl a join lineage l on l.id=a.page_id
      join km.ingest_sources s on (s.tenant_id,s.id)=(a.tenant_id,a.source_id)
      where a.tenant_id=${tenant} and (s.revoked_at is not null or
        not(coalesce(${member}::uuid=any(a.member_ids),false) or coalesce(${client}::uuid=s.runner_id,false))))
    and not exists(select from km.private_resources v join lineage l on l.id=v.id
      where v.tenant_id=${tenant} and v.member_id is distinct from ${member}::uuid)
    and g.tenant_id=${tenant} and (g.member_id=${member} or g.client_id=${client} or g.group_id in (select id from groups))
      and ${request.action}=any(r.actions)
      and (g.resource_id is null or g.resource_id in (select id from lineage))
      and (${request.resource}::uuid is null or exists(select from lineage))
      and g.valid_from<=clock_timestamp() and (g.valid_until is null or g.valid_until>clock_timestamp())
      and (g.channel is null or g.channel=${request.channel}) and (g.purpose is null or g.purpose=${request.purpose})
      and (g.effect='deny' or not g.require_step_up or ${steppedUp})
      and (not ${request.external} or not exists(select from lineage where classification='restricted'
        or not (classification=any(${request.allowedExternalClassifications ?? ["public", "internal"]}::text[]))))
  `.execute(tx)
  ).rows;
}

// Whether a person may still publish here. Used when a file they sent is ready.
// The second factor was asked when it was sent.
export async function mayStillPublish(
  tx: TenantTransaction,
  tenant: string,
  member: string,
  resource: string,
  // A connection also needs what was asked when it was made.
  connected = false,
) {
  for (const action of [
    "content.read",
    "content.edit",
    "content.publish",
    ...(connected ? ["knowledge.govern", "content.acl.manage"] : []),
  ]) {
    const effects = await policyEffects(
      tx,
      tenant,
      { member, client: null, steppedUp: true },
      { action, resource, channel: "web", purpose: "default", external: false },
    );
    if (
      !effects.some(({ effect }) => effect === "allow") ||
      effects.some(({ effect }) => effect === "deny")
    )
      return false;
  }
  return true;
}
