import { randomUUID } from "node:crypto";
import { sql, type TenantTransaction } from "@km/foundation";
import { audit, changeEpoch, type Sessions } from "../identity/sessions.js";
import {
  localMember,
  requirePermission,
  requireStepUp,
} from "../identity/policy.js";
import {
  digest,
  email,
  hashPassword,
  id,
  IdentityError,
  parseToken,
  seal,
  string,
  token,
  unseal,
} from "../identity/security.js";
import {
  allowedUrl,
  configFrom,
  oidcFinish,
  oidcKeys,
  oidcLogout,
  spMetadata,
  oidcStart,
  publicOrigin,
  randomSecret,
  samlFinish,
  samlStart,
  samlLogout,
  samlLogoutUrl,
  validateSigningKey,
  type Config,
  type Principal,
  type Protocol,
} from "./protocol.js";

type Connection = {
  id: string;
  name: string;
  protocol: Protocol;
  config: Config;
  credential: string | null;
  enabled: boolean;
  verified_at: Date | null;
  revision: number;
};
type Attempt = {
  nonce: string;
  verifier: string;
  requestId: string;
  started: string;
  member?: string;
  sessionId?: string;
  assisted?: boolean;
  supersedeIdentityId?: string;
};
type Link = { id: string; member_id: string; revoked_at: Date | null };

const purpose = (tenant: string, key: string) => "idp:" + tenant + ":" + key;
const callback = (key: string, protocol: Protocol) =>
  publicOrigin() +
  "/v1/sso/" +
  key +
  (protocol === "oidc" ? "/callback" : "/acs");

export class Federation {
  constructor(private readonly sessions: Sessions) {}

  private async connection(tx: TenantTransaction, key: string) {
    const row = (
      await sql<Connection>`select c.* from km.idp_connections c join km.organizations o using(tenant_id) where c.id=${key} and o.state='active'`.execute(
        tx,
      )
    ).rows[0];
    if (!row) throw new IdentityError(404);
    return row;
  }

  private async revokeConnection(
    tx: TenantTransaction,
    tenant: string,
    key: string,
  ) {
    await sql`update km.session_families set revoked_at=coalesce(revoked_at,clock_timestamp()) where external_identity_id in
      (select id from km.external_identities where connection_id=${key})`.execute(
      tx,
    );
    await sql`delete from km.federated_group_members where identity_id in
      (select id from km.external_identities where connection_id=${key})`.execute(
      tx,
    );
    await changeEpoch(tx, tenant);
  }

  async providers(tenant: string) {
    return this.sessions.dependencies.inTenant(
      tenant,
      async (tx) =>
        (
          await sql`select c.id,c.name,c.protocol from km.idp_connections c join km.organizations o using(tenant_id)
        where c.enabled and c.verified_at is not null and o.state='active' order by c.name,c.id`.execute(
            tx,
          )
        ).rows,
    );
  }

  async administration(
    auth: unknown,
    method: string,
    path: string,
    body: Record<string, unknown>,
  ) {
    return this.sessions.withActor(auth, async (tx, tenant, actor) => {
      const current = await requirePermission(
        tx,
        tenant,
        actor,
        "identity.policy.manage",
        method !== "GET",
      );
      if (!current.admin) throw new IdentityError(403);
      if (path === "/v1/sso-policy") {
        if (method === "GET")
          return (
            await sql`select require_sso from km.organizations where tenant_id=${tenant}`.execute(
              tx,
            )
          ).rows[0];
        if (method !== "PATCH" || typeof body.required !== "boolean")
          throw new IdentityError(400);
        await sql`select pg_advisory_xact_lock(71189021,hashtext(${tenant}))`.execute(
          tx,
        );
        if (body.emergencyMemberId !== undefined) {
          const key = id(body.emergencyMemberId);
          const updated = await sql`update km.memberships set sso_emergency=true
            where id=${key} and state='active' and admin and totp_secret is not null returning id`.execute(
            tx,
          );
          if (!updated.rows.length) throw new IdentityError(409);
          await sql`update km.memberships set sso_emergency=false where sso_emergency and id<>${key}`.execute(
            tx,
          );
        }
        if (body.required) {
          const state = (
            await sql<{ emergency: boolean; provider: boolean }>`
            select exists(select from km.memberships where sso_emergency and state='active' and admin and totp_secret is not null) emergency,
              exists(select from km.idp_connections where enabled and verified_at is not null) provider`.execute(
              tx,
            )
          ).rows[0];
          if (!state?.emergency || !state.provider)
            throw new IdentityError(409);
          await sql`update km.session_families set revoked_at=clock_timestamp() where revoked_at is null and external_identity_id is null
            and member_id not in(select id from km.memberships where sso_emergency)`.execute(
            tx,
          );
        }
        await sql`update km.organizations set require_sso=${body.required} where tenant_id=${tenant}`.execute(
          tx,
        );
        await changeEpoch(tx, tenant);
        await audit(tx, tenant, current.id, "identity.sso-policy");
        return { required: body.required };
      }

      const route =
        /^\/v1\/idp-connections(?:\/([^/]+)(?:\/(tests|activate))?)?$/.exec(
          path,
        );
      if (!route) throw new IdentityError(404);
      const key = route[1] ? id(route[1]) : null;
      const action = route[2];
      if (method !== "GET")
        await sql`select pg_advisory_xact_lock(71189021,hashtext(${tenant}))`.execute(
          tx,
        );
      const existing = key ? await this.connection(tx, key) : null;
      if (method === "GET" && !action)
        return (
          await sql`select id,name,protocol,enabled,verified_at,revision,
          credential is not null as has_credential,config - 'certificates' - 'signingCert' as config from km.idp_connections
          where (${key}::uuid is null or id=${key}) order by name,id limit 100`.execute(
            tx,
          )
        ).rows;
      await sql`select pg_advisory_xact_lock(71189021,hashtext(${tenant}))`.execute(
        tx,
      );
      if (
        (method === "POST" && !key) ||
        (method === "PATCH" && existing && !action)
      ) {
        const protocol = existing?.protocol ?? body.protocol;
        if (protocol !== "oidc" && protocol !== "saml")
          throw new IdentityError(400);
        const config = configFrom(protocol, body.config ?? existing?.config);
        if (existing && config.issuer !== existing.config.issuer)
          throw new IdentityError(409);
        for (const group of new Set(Object.values(config.groups))) {
          const rows =
            await sql`select 1 from km.identity_groups where id=${id(group)}`.execute(
              tx,
            );
          if (!rows.rows.length) throw new IdentityError(404);
        }
        const name = string(body.name ?? existing?.name, 120);
        const target = existing?.id ?? randomUUID();
        const credential =
          body.credential === undefined
            ? (existing?.credential ?? null)
            : body.credential === null
              ? null
              : await seal(
                  string(body.credential, 10000),
                  purpose(tenant, target),
                );
        if (protocol === "saml")
          validateSigningKey(
            config,
            credential
              ? await unseal(credential, purpose(tenant, target))
              : null,
          );
        if (existing) {
          await sql`update km.idp_connections set name=${name},config=${JSON.stringify(config)}::jsonb,
            credential=${credential},enabled=false,verified_at=null,revision=revision+1 where id=${target}`.execute(
            tx,
          );
          await this.revokeConnection(tx, tenant, target);
        } else {
          await sql`insert into km.idp_connections(tenant_id,id,name,protocol,config,credential)
            values(${tenant},${target},${name},${protocol},${JSON.stringify(config)}::jsonb,${credential})`.execute(
            tx,
          );
        }
        await audit(
          tx,
          tenant,
          current.id,
          existing ? "identity.idp-rotate" : "identity.idp-create",
          "success",
          target,
        );
        return { id: target, enabled: false };
      }
      if (existing && method === "POST" && action === "tests") {
        const config = configFrom(existing.protocol, existing.config);
        publicOrigin();
        if (existing.protocol === "oidc") {
          const keys = await oidcKeys(config);
          if (
            !Array.isArray(keys.keys) ||
            !keys.keys.some((k) => k.kty === "RSA" || k.kty === "EC")
          )
            throw new IdentityError(409);
        } else
          await samlStart(
            config,
            callback(existing.id, "saml"),
            "configuration-test",
            randomUUID(),
          );
        const verified =
          await sql`update km.idp_connections set verified_at=clock_timestamp() where id=${existing.id}
          and revision=${existing.revision} returning id`.execute(tx);
        if (!verified.rows.length) throw new IdentityError(409);
        await audit(
          tx,
          tenant,
          current.id,
          "identity.idp-test",
          "success",
          existing.id,
        );
        return { verified: true };
      }
      if (existing && method === "POST" && action === "activate") {
        if (!existing.verified_at) throw new IdentityError(409);
        await sql`update km.idp_connections set enabled=true where id=${existing.id}`.execute(
          tx,
        );
        await audit(
          tx,
          tenant,
          current.id,
          "identity.idp-activate",
          "success",
          existing.id,
        );
        return { enabled: true };
      }
      if (existing && method === "DELETE" && !action) {
        await sql`update km.idp_connections set enabled=false,credential=null,verified_at=null,revision=revision+1 where id=${existing.id}`.execute(
          tx,
        );
        await this.revokeConnection(tx, tenant, existing.id);
        await audit(
          tx,
          tenant,
          current.id,
          "identity.idp-disable",
          "success",
          existing.id,
        );
        return { enabled: false };
      }
      throw new IdentityError(404);
    });
  }

  async start(
    tenant: string,
    key: string,
    browser: string,
    address: string,
    auth?: unknown,
    invitation?: unknown,
  ) {
    await this.sessions.limit(tenant, "sso-start:" + address, 30);
    const make = async (
      tx: TenantTransaction,
      linked?: Pick<
        Attempt,
        "member" | "sessionId" | "assisted" | "supersedeIdentityId"
      >,
    ) => {
      const c = await this.connection(tx, key);
      if (!c.enabled || !c.verified_at) throw new IdentityError(404);
      const state =
        Buffer.from(tenant.replaceAll("-", ""), "hex").toString("base64url") +
        "." +
        randomSecret();
      const attempt: Attempt = {
        nonce: randomSecret(),
        verifier: randomSecret(),
        requestId: "_" + randomUUID(),
        started: new Date().toISOString(),
        ...linked,
      };
      const url =
        c.protocol === "oidc"
          ? oidcStart(
              c.config,
              callback(key, c.protocol),
              state,
              attempt.nonce,
              attempt.verifier,
            )
          : await samlStart(
              c.config,
              callback(key, c.protocol),
              state,
              attempt.requestId,
              c.credential
                ? await unseal(c.credential, purpose(tenant, key))
                : null,
            );
      await sql`delete from km.sso_attempts where expires_at<clock_timestamp()`.execute(
        tx,
      );
      await sql`insert into km.sso_attempts values(${tenant},${digest(state)},${key},${c.revision},${digest(browser)},
        ${JSON.stringify(attempt)}::jsonb,clock_timestamp()+interval '5 minutes')`.execute(
        tx,
      );
      return { url };
    };
    if (auth)
      return this.sessions.withActor(auth, async (tx, ownTenant, actor) => {
        const member = localMember(actor);
        if (tenant !== ownTenant) throw new IdentityError(403);
        requireStepUp(member);
        return make(tx, { member: member.id, sessionId: member.session_id });
      });
    if (invitation !== undefined) {
      const proof = parseToken(invitation, ["z"]);
      if (proof.tenant !== tenant) throw new IdentityError(401);
      return this.sessions.dependencies.inTenant(tenant, async (tx) => {
        const c = await this.connection(tx, key);
        const row = (
          await sql<{
            payload: { member: string; supersedeIdentityId?: string };
          }>`delete from km.sso_attempts
          where digest=${proof.digest} and connection_id=${key} and revision=${c.revision}
            and browser='assisted' and expires_at>clock_timestamp() returning payload`.execute(
            tx,
          )
        ).rows[0];
        if (!row) throw new IdentityError(401);
        return make(tx, {
          member: row.payload.member,
          assisted: true,
          ...(row.payload.supersedeIdentityId
            ? { supersedeIdentityId: row.payload.supersedeIdentityId }
            : {}),
        });
      });
    }
    return this.sessions.dependencies.inTenant(tenant, (tx) => make(tx));
  }

  async finish(
    protocol: Protocol,
    key: string,
    state: unknown,
    browser: string,
    payload: unknown,
    address: string,
  ) {
    const value = string(state, 66);
    if (!/^[A-Za-z0-9_-]{22}\.[A-Za-z0-9_-]{43}$/.test(value))
      throw new IdentityError(401);
    const seed = Buffer.from(value.slice(0, 22), "base64url");
    if (seed.toString("base64url") !== value.slice(0, 22))
      throw new IdentityError(401);
    const h = seed.toString("hex");
    const tenant = id(
      [
        h.slice(0, 8),
        h.slice(8, 12),
        h.slice(12, 16),
        h.slice(16, 20),
        h.slice(20),
      ].join("-"),
    );
    const parsed = { digest: digest(value) };
    await this.sessions.limit(tenant, "sso-callback:" + address, 40);
    try {
      const { row, c } = await this.sessions.dependencies.inTenant(
        tenant,
        async (tx) => {
          const row = (
            await sql<{
              revision: number;
              payload: Attempt;
            }>`delete from km.sso_attempts
          where digest=${parsed.digest} and browser=${digest(browser)} and connection_id=${key}
          and expires_at>clock_timestamp() returning revision,payload`.execute(
              tx,
            )
          ).rows[0];
          if (!row) throw new IdentityError(401);
          return { row, c: await this.connection(tx, key) };
        },
      );
      if (
        !c.enabled ||
        !c.verified_at ||
        c.revision !== row.revision ||
        c.protocol !== protocol
      )
        throw new IdentityError(401);
      const a = row.payload;
      const secret = c.credential
        ? await unseal(c.credential, purpose(tenant, key))
        : null;
      const result =
        protocol === "oidc"
          ? {
              principal: await oidcFinish(
                c.config,
                callback(key, protocol),
                string(payload, 4000),
                a.nonce,
                a.verifier,
                secret,
              ),
              assertionId: null,
            }
          : await samlFinish(
              c.config,
              callback(key, protocol),
              string(payload, 90000),
              a.requestId,
              a.started,
            );
      return this.sessions.dependencies.inTenant(tenant, async (tx) => {
        await sql`select pg_advisory_xact_lock(71189021,hashtext(${tenant}))`.execute(
          tx,
        );
        const live = await this.connection(tx, key);
        if (!live.enabled || live.revision !== c.revision)
          throw new IdentityError(401);
        if (result.assertionId) {
          await sql`delete from km.sso_replays where expires_at<clock_timestamp()`.execute(
            tx,
          );
          const unique = await sql`insert into km.sso_replays values
            (${tenant},${key},${digest(result.assertionId)},clock_timestamp()+interval '10 minutes')
            on conflict do nothing returning digest`.execute(tx);
          if (!unique.rows.length) throw new IdentityError(401);
        }
        const link = await this.bind(tx, tenant, live, result.principal, a);
        const proof = token(tenant, "y");
        const handoff = {
          identity: link.id,
          member: link.member_id,
          session: result.principal.session
            ? digest(result.principal.session)
            : null,
        };
        await sql`insert into km.sso_attempts values(${tenant},${digest(proof)},${key},${live.revision},${digest(browser)},
          ${JSON.stringify(handoff)}::jsonb,clock_timestamp()+interval '60 seconds')`.execute(
          tx,
        );
        await audit(
          tx,
          tenant,
          link.member_id,
          "identity.sso-verified",
          "success",
          key,
        );
        return proof;
      });
    } catch {
      await this.sessions.dependencies.inTenant(tenant, (tx) =>
        audit(tx, tenant, null, "identity.sso-denied", "denied", key),
      );
      throw new IdentityError(401);
    }
  }

  private async bind(
    tx: TenantTransaction,
    tenant: string,
    c: Connection,
    principal: Principal,
    attempt: Attempt,
  ) {
    let link = (
      await sql<Link>`select id,member_id,revoked_at from km.external_identities
      where connection_id=${c.id} and issuer=${c.config.issuer} and subject=${principal.subject}`.execute(
        tx,
      )
    ).rows[0];
    if (attempt.member && !attempt.assisted) {
      const session =
        await sql`select 1 from km.session_families where id=${attempt.sessionId} and member_id=${attempt.member}
        and revoked_at is null and expires_at>clock_timestamp() and step_until>clock_timestamp()`.execute(
          tx,
        );
      if (!session.rows.length) throw new IdentityError(401);
    }
    if (attempt.supersedeIdentityId) {
      if (
        !attempt.assisted ||
        !attempt.member ||
        !link ||
        link.id !== attempt.supersedeIdentityId ||
        !link.revoked_at ||
        link.member_id === attempt.member
      )
        throw new IdentityError(401);
      const predecessor = link.member_id;
      const moved =
        await sql`update km.external_identities e set member_id=${attempt.member}
        where id=${link.id} and revoked_at is not null and exists(select from km.memberships
          where id=e.member_id and state in ('suspended','closed')) returning id`.execute(
          tx,
        );
      if (!moved.rows.length) throw new IdentityError(401);
      await sql`delete from km.federated_group_members where identity_id=${link.id}`.execute(
        tx,
      );
      await changeEpoch(tx, tenant);
      await audit(
        tx,
        tenant,
        attempt.member,
        "identity.external-consolidation",
        "success",
        link.id,
      );
      await audit(
        tx,
        tenant,
        attempt.member,
        "identity.external-predecessor",
        "success",
        predecessor,
      );
      link = { ...link, member_id: attempt.member };
    }
    if (
      (link?.revoked_at && !attempt.member) ||
      (link && attempt.member && link.member_id !== attempt.member)
    )
      throw new IdentityError(401);
    // In a company that may only read, whoever already has access signs in, and
    // nobody new comes in.
    const reading =
      (
        await sql`select from km.organizations where tenant_id=${tenant} and billing_stage='read_only'`.execute(
          tx,
        )
      ).rows.length > 0;
    if (reading && (!link || link.revoked_at)) throw new IdentityError(401);
    if (!link) {
      let member = attempt.member;
      if (!member) {
        if (!c.config.jit || !principal.email) throw new IdentityError(401);
        const address = email(principal.email);
        const key = randomUUID();
        const unavailablePassword = await hashPassword(randomSecret());
        const row =
          await sql`insert into km.memberships(tenant_id,id,email,name,password_hash)
          select tenant_id,${key},${address},${address},${unavailablePassword} from km.organizations where state='active'
          on conflict do nothing returning id`.execute(tx);
        if (!row.rows.length) throw new IdentityError(401);
        member = key;
      }
      link = { id: randomUUID(), member_id: member, revoked_at: null };
      await sql`insert into km.external_identities (tenant_id,id,connection_id,member_id,issuer,subject)
        values(${tenant},${link.id},${c.id},${member},${c.config.issuer},${principal.subject})`.execute(
        tx,
      );
      await audit(
        tx,
        tenant,
        member,
        "identity.external-link",
        "success",
        link.id,
      );
    } else if (link.revoked_at) {
      await sql`update km.external_identities set revoked_at=null where id=${link.id}`.execute(
        tx,
      );
    }
    const active =
      await sql`select 1 from km.memberships where id=${link.member_id} and state='active'
      and (guest_until is null or guest_until>clock_timestamp())`.execute(tx);
    if (!active.rows.length) throw new IdentityError(401);
    const mapped = [
      ...new Set(
        principal.groups
          .filter((group) => Object.hasOwn(c.config.groups, group))
          .map((group) => c.config.groups[group]!),
      ),
    ];
    const previous = (
      await sql<{
        group_id: string;
      }>`select group_id from km.federated_group_members where identity_id=${link.id}`.execute(
        tx,
      )
    ).rows;
    const groups = reading
      ? mapped.filter((group) => previous.some((g) => g.group_id === group))
      : mapped;
    if (
      previous.length !== groups.length ||
      previous.some((g) => !groups.includes(g.group_id))
    ) {
      await sql`delete from km.federated_group_members where identity_id=${link.id}`.execute(
        tx,
      );
      await sql`insert into km.federated_group_members select ${tenant},${link.id},id from km.identity_groups
        where id=any(${groups}::uuid[])`.execute(tx);
      await changeEpoch(tx, tenant);
      await audit(
        tx,
        tenant,
        link.member_id,
        "identity.external-groups",
        "success",
        link.id,
      );
    }
    return link;
  }

  async redeem(value: unknown, browser: string) {
    const proof = parseToken(value, ["y"]);
    return this.sessions.dependencies.inTenant(proof.tenant, async (tx) => {
      await sql`select pg_advisory_xact_lock(71189021,hashtext(${proof.tenant}))`.execute(
        tx,
      );
      const row = (
        await sql<{
          connection_id: string;
          revision: number;
          payload: { identity: string; member: string; session: string | null };
        }>`
        delete from km.sso_attempts where digest=${proof.digest} and browser=${digest(browser)}
        and expires_at>clock_timestamp() returning connection_id,revision,payload`.execute(
          tx,
        )
      ).rows[0];
      if (!row) throw new IdentityError(401);
      const c = await this.connection(tx, row.connection_id);
      if (c.revision !== row.revision) throw new IdentityError(401);
      return this.sessions.federatedSession(
        tx,
        proof.tenant,
        row.payload.member,
        row.payload.identity,
        row.payload.session,
      );
    });
  }

  async invite(auth: unknown, body: Record<string, unknown>) {
    return this.sessions.withActor(auth, async (tx, tenant, actor) => {
      const admin = await requirePermission(
        tx,
        tenant,
        actor,
        "identity.policy.manage",
        true,
      );
      if (!admin.admin) throw new IdentityError(403);
      const key = id(body.connectionId),
        member = id(body.memberId);
      const c = await this.connection(tx, key);
      if (!c.enabled || !c.verified_at) throw new IdentityError(409);
      const supersede =
        body.supersedeIdentityId == null ? null : id(body.supersedeIdentityId);
      if (supersede) {
        const valid =
          await sql`select from km.external_identities e join km.memberships m
          on (m.tenant_id,m.id)=(e.tenant_id,e.member_id) where e.id=${supersede} and e.connection_id=${key}
          and e.revoked_at is not null and e.member_id<>${member} and m.state in ('suspended','closed')`.execute(
            tx,
          );
        if (!valid.rows.length) throw new IdentityError(409);
      }
      const ticket = token(tenant, "z");
      const rows = await sql`insert into km.sso_attempts
        select ${tenant},${digest(ticket)},${key},${c.revision},'assisted',jsonb_build_object('member',id,'supersedeIdentityId',${supersede}::uuid),clock_timestamp()+interval '10 minutes'
        from km.memberships where id=${member} and state='active' returning digest`.execute(
        tx,
      );
      if (!rows.rows.length) throw new IdentityError(404);
      await audit(
        tx,
        tenant,
        admin.id,
        "identity.external-invitation",
        "success",
        member,
      );
      return { ticket, expiresIn: 600 };
    });
  }

  async links(
    auth: unknown,
    method: string,
    key?: string,
    selected?: string | null,
  ) {
    return this.sessions.withActor(auth, async (tx, tenant, actor) => {
      const current = localMember(actor);
      if (method === "GET" && !key) {
        const member = selected ? id(selected) : current.id;
        if (member !== current.id) {
          await requirePermission(
            tx,
            tenant,
            actor,
            "identity.policy.manage",
            true,
          );
          if (!current.admin) throw new IdentityError(403);
        }
        return (
          await sql`select e.id,c.name,e.revoked_at from km.external_identities e
        join km.idp_connections c on (c.tenant_id,c.id)=(e.tenant_id,e.connection_id)
        where e.member_id=${member} order by c.name,e.id`.execute(tx)
        ).rows;
      }
      if (method !== "DELETE" || !key) throw new IdentityError(403);
      requireStepUp(current);
      await sql`select pg_advisory_xact_lock(71189021,hashtext(${tenant}))`.execute(
        tx,
      );
      const updated =
        await sql`update km.external_identities set revoked_at=clock_timestamp()
        where id=${id(key)} and (member_id=${current.id} or ${current.admin}) returning id`.execute(
          tx,
        );
      if (!updated.rows.length) throw new IdentityError(404);
      await sql`delete from km.sso_attempts where payload->>'identity'=${key}`.execute(
        tx,
      );
      await sql`delete from km.proofs where external_identity_id=${key}`.execute(
        tx,
      );
      await sql`update km.session_families set revoked_at=coalesce(revoked_at,clock_timestamp()) where external_identity_id=${key}`.execute(
        tx,
      );
      await changeEpoch(tx, tenant);
      await audit(
        tx,
        tenant,
        current.id,
        "identity.external-unlink",
        "success",
        key,
      );
      return { revoked: true };
    });
  }

  async metadata(tenant: string, key: string) {
    return this.sessions.dependencies.inTenant(tenant, async (tx) => {
      const c = await this.connection(tx, key);
      if (c.protocol !== "saml") throw new IdentityError(404);
      const privateKey = c.credential
        ? await unseal(c.credential, purpose(tenant, key))
        : null;
      return spMetadata(
        c.config,
        callback(key, "saml"),
        privateKey,
        c.config.logoutUrl
          ? publicOrigin() +
              "/v1/sso/" +
              key +
              "/slo?" +
              new URLSearchParams({ tenant })
          : undefined,
      );
    });
  }

  async backchannel(
    tenant: string,
    key: string,
    value: unknown,
    protocol: Protocol = "oidc",
  ) {
    await this.sessions.limit(tenant, "sso-backchannel:" + key, 60);
    const c = await this.sessions.dependencies.inTenant(tenant, (tx) =>
      this.connection(tx, key),
    );
    if (!c.enabled || c.protocol !== protocol) throw new IdentityError(404);
    let event;
    try {
      event =
        protocol === "oidc"
          ? await oidcLogout(c.config, string(value, 32000))
          : await samlLogout(
              c.config,
              callback(key, "saml"),
              publicOrigin() +
                "/v1/sso/" +
                key +
                "/slo?" +
                new URLSearchParams({ tenant }),
              string(value, 90000),
            );
    } catch {
      throw new IdentityError(401);
    }
    return this.sessions.dependencies.inTenant(tenant, async (tx) => {
      await sql`select pg_advisory_xact_lock(71189021,hashtext(${tenant}))`.execute(
        tx,
      );
      const live = await this.connection(tx, key);
      if (!live.enabled || live.revision !== c.revision)
        throw new IdentityError(401);
      await sql`delete from km.sso_replays where expires_at<clock_timestamp()`.execute(
        tx,
      );
      const replay =
        await sql`insert into km.sso_replays values(${tenant},${key},${digest("logout:" + event.event)},clock_timestamp()+interval '10 minutes')
        on conflict do nothing returning digest`.execute(tx);
      if (!replay.rows.length) return { accepted: true };
      const sid = event.session ? digest(event.session) : null;
      await sql`update km.session_families s set revoked_at=clock_timestamp()
        where revoked_at is null and (${sid}::text is null or s.external_session_digest=${sid})
          and exists(select from km.external_identities e where id=s.external_identity_id and connection_id=${key}
            and (${event.subject}::text is null or subject=${event.subject}))`.execute(
        tx,
      );
      // A signed logout also invalidates handoffs and MFA challenges created before it.
      await sql`delete from km.sso_attempts where connection_id=${key}`.execute(
        tx,
      );
      await sql`delete from km.proofs where external_identity_id in
        (select id from km.external_identities where connection_id=${key}
        and (${event.subject}::text is null or subject=${event.subject}))`.execute(
        tx,
      );
      await changeEpoch(tx, tenant);
      await audit(tx, tenant, null, "identity.sso-backchannel", "success", key);
      return { accepted: true };
    });
  }

  async logout(auth: unknown) {
    return this.sessions.withActor(auth, async (tx, tenant, actor) => {
      const current = localMember(actor);
      const row = (
        await sql<{
          config: Config | null;
          protocol: Protocol | null;
          subject: string | null;
          connection_id: string | null;
          credential: string | null;
        }>`select c.config,c.protocol,e.subject,c.id connection_id,c.credential from km.session_families s left join km.external_identities e
        on (e.tenant_id,e.id)=(s.tenant_id,s.external_identity_id) left join km.idp_connections c
        on (c.tenant_id,c.id)=(e.tenant_id,e.connection_id) where s.id=${current.session_id}`.execute(
          tx,
        )
      ).rows[0];
      await sql`update km.session_families set revoked_at=clock_timestamp() where id=${current.session_id}`.execute(
        tx,
      );
      await changeEpoch(tx, tenant);
      await audit(
        tx,
        tenant,
        current.id,
        "identity.sso-logout",
        "success",
        current.session_id,
      );
      let url: string | null = null;
      // Provider logout is secondary to durable local revocation.
      if (row?.config?.logoutUrl) {
        try {
          if (row.protocol === "saml" && row.subject && row.connection_id)
            url = await samlLogoutUrl(
              row.config,
              callback(row.connection_id, "saml"),
              row.subject,
              row.credential
                ? await unseal(
                    row.credential,
                    purpose(tenant, row.connection_id),
                  )
                : null,
            );
          if (row.protocol === "oidc") {
            const target = allowedUrl(row.config.logoutUrl);
            target.search = "";
            target.searchParams.set("client_id", row.config.clientId);
            // Cognito uses logout_uri; generic OIDC uses post_logout_redirect_uri.
            const field = /\.auth\.[a-z0-9-]+\.amazoncognito\.com$/.test(
              target.hostname,
            )
              ? "logout_uri"
              : "post_logout_redirect_uri";
            target.searchParams.set(field, publicOrigin() + "/");
            url = target.href;
          }
        } catch {
          /* A provider configuration error never retains a local session. */
        }
      }
      return { loggedOut: true, ...(url ? { url } : {}) };
    });
  }
}
