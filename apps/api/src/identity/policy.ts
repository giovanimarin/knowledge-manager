import { requiresMfa } from "./auth-config.js";
import {
  verifyPrivate,
  type PrivateScope,
} from "../ingestion/private-proof.js";
import {
  sql,
  unhomologatedLineage,
  type TenantTransaction,
} from "@km/foundation";
import { IdentityError, id, string } from "./security.js";
import type { Actor } from "./sessions.js";

export const actions = [
  "identity.members.manage",
  "identity.policy.manage",
  "identity.service.manage",
  "identity.audit.read",
  "identity.access.inspect",
  "content.read",
  "content.comment",
  "content.edit",
  "content.approve",
  "content.publish",
  "content.acl.manage",
  "knowledge.query",
  "knowledge.govern",
  "billing.read",
] as const;
export type Action = (typeof actions)[number];
export const action = (value: unknown) => {
  if (typeof value !== "string" || !actions.includes(value as Action))
    throw new IdentityError(400);
  return value as Action;
};

export function localMember(actor: Actor) {
  if (actor.kind !== "member") throw new IdentityError(403);
  return actor.member;
}

type PolicyActor =
  | Extract<Actor, { kind: "service" }>
  | {
      kind: "member";
      member: Pick<
        Extract<Actor, { kind: "member" }>["member"],
        "id" | "admin" | "require_mfa" | "totp_secret" | "stepped_up"
      >;
    };

export function requireEnrollment(actor: PolicyActor) {
  if (
    actor.kind === "member" &&
    requiresMfa(actor.member) &&
    !actor.member.totp_secret
  )
    throw new IdentityError(403);
}

export async function assess(
  tx: TenantTransaction,
  tenant: string,
  actor: PolicyActor,
  request: {
    action: Action;
    resource: string | null;
    channel: string;
    purpose: string;
    external: boolean;
    allowedExternalClassifications?: readonly string[];
    // Only to erase: a document whose origin denies access can still be removed.
    ignoreOrigin?: boolean;
  },
) {
  requireEnrollment(actor);
  const member = actor.kind === "member" ? actor.member.id : null;
  const client = actor.kind === "service" ? actor.service.id : null;
  const steppedUp = actor.kind === "member" && actor.member.stepped_up;
  const localEffects = async () =>
    (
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
  const admin =
    actor.kind === "member" &&
    actor.member.admin &&
    request.action.startsWith("identity.") &&
    request.resource === null;
  const allowed = (rows: { effect: string }[]) =>
    (admin || rows.some((row) => row.effect === "allow")) &&
    !rows.some((row) => row.effect === "deny");
  if (!allowed(await localEffects())) return false;
  if (!request.resource) return true;
  const remote = await verifyPrivateLineage(
    tx,
    tenant,
    request.resource,
    member,
  );
  return remote === null || (remote && allowed(await localEffects()));
}

// Groups resources that always receive the same decision from assess: same
// parent, classification and direct source, and nothing that names the resource
// itself. A resource with a rule, a denial or an origin of its own stays alone.
// Any new condition of assess about one resource must also separate it here.
export async function decisionGroups(
  tx: TenantTransaction,
  tenant: string,
  resources: string[],
) {
  const { rows } = await sql<{ members: string[] }>`
    select array_agg(r.id::text order by r.id) members
    from km.identity_resources r
    left join km.wiki_pages p on (p.tenant_id,p.id)=(r.tenant_id,r.id)
    where r.tenant_id=${tenant} and r.id=any(${resources}::uuid[])
    group by r.parent_id,r.classification,p.source_id,case when r.parent_id is null
      or exists(select from km.identity_grants g where g.tenant_id=${tenant} and g.resource_id=r.id)
      or exists(select from km.ingest_origin_denials d where d.tenant_id=${tenant} and d.page_id=r.id)
      or exists(select from km.ingest_origin_acl a where a.tenant_id=${tenant} and a.page_id=r.id)
      or exists(select from km.ingest_objects o where o.tenant_id=${tenant} and o.page_id=r.id
        and (o.state<>'direct' or o.proof_required or o.source_id is distinct from p.source_id))
      then r.id end`.execute(tx);
  return rows.map(({ members }) => members);
}

// Source documents follow their space, except those with rules of their own.
export async function mayEraseDocuments(
  tx: TenantTransaction,
  tenant: string,
  actor: PolicyActor,
  pages: string[],
) {
  const { rows } = await sql<{ resource_id: string }>`
    select distinct resource_id from km.identity_grants
    where tenant_id=${tenant} and resource_id=any(${pages}::uuid[])`.execute(
    tx,
  );
  for (const { resource_id: resource } of rows)
    for (const action of ["content.read", "content.acl.manage"] as const)
      if (
        !(await assess(tx, tenant, actor, {
          action,
          resource,
          channel: "web",
          purpose: "default",
          external: false,
          ignoreOrigin: true,
        }))
      )
        return false;
  return true;
}

async function verifyPrivateLineage(
  tx: TenantTransaction,
  tenant: string,
  resource: string,
  member: string | null,
) {
  async function bindings() {
    return (
      await sql<PrivateScope>`
      with recursive lineage(id,parent_id) as (
        select id,parent_id from km.identity_resources where tenant_id=${tenant} and id=${resource}
        union select r.id,r.parent_id from km.identity_resources r join lineage l on l.parent_id=r.id
        where r.tenant_id=${tenant}
      )
      , protected_pages(id) as (
        select a.page_id from km.ingest_origin_acl a join lineage l on l.id=a.page_id
        where a.tenant_id=${tenant} and a.proof_mode='native-private'
        union
        select i.page_id from km.ingest_objects i join lineage l on l.id=i.page_id
        where i.tenant_id=${tenant} and i.proof_required
      )
      select ${tenant}::uuid as tenant,s.id as source,s.provider,s.target,i.remote_key as object,i.version,
        ${member}::uuid as member,m.value->>'remote' as principal,t.policy_epoch::text as policy,
        s.credential_version as "credentialVersion"
      from protected_pages p
      left join km.ingest_origin_acl a on a.tenant_id=${tenant} and a.page_id=p.id
        and a.proof_mode='native-private'
      left join km.ingest_sources s on (s.tenant_id,s.id)=(a.tenant_id,a.source_id)
      left join km.organizations t on t.tenant_id=a.tenant_id
      left join km.ingest_objects i on (i.tenant_id,i.source_id,i.page_id)=(a.tenant_id,a.source_id,a.page_id)
        and i.state='draft' and i.proof_required and s.revoked_at is null and t.state='active'
      left join lateral jsonb_array_elements(s.principal_mapping) m(value) on m.value->>'member'=${member}
      order by source,object,principal
    `.execute(tx)
    ).rows;
  }
  const before = await bindings();
  if (!before.length) return null;
  if (
    !member ||
    before.some((proof) => !proof.object || !proof.principal || !proof.target)
  )
    return false;
  const valid = await Promise.all(before.map(verifyPrivate));
  return (
    valid.every(Boolean) &&
    JSON.stringify(before) === JSON.stringify(await bindings())
  );
}

export const accessRequest = (body: Record<string, unknown>) => ({
  action: action(body.action),
  resource: body.resourceId === undefined ? null : id(body.resourceId),
  channel: body.channel === undefined ? "web" : string(body.channel, 60),
  purpose: body.purpose === undefined ? "default" : string(body.purpose, 120),
  external: body.external === true,
});

export async function requirePermission(
  tx: TenantTransaction,
  tenant: string,
  actor: Actor,
  permission: Action,
  step = false,
) {
  const current = localMember(actor);
  if (
    (step && !current.stepped_up) ||
    !(await assess(tx, tenant, actor, {
      action: permission,
      resource: null,
      channel: "web",
      purpose: "default",
      external: false,
    }))
  )
    throw new IdentityError(403);
  return current;
}
