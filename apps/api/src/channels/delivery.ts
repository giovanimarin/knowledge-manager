import { randomUUID } from "node:crypto";
import { sql, type Dependencies, type TenantTransaction } from "@km/foundation";
import { audit } from "../identity/sessions.js";
import { id, seal, unseal } from "../identity/security.js";
import type { ChannelEvent } from "./channels.js";

export type Principal = { link_id: string; member_id: string };
type Envelope = {
  installation_id: string;
  provider_event_id: string;
  attempts: number;
  generation: number;
  payload: string;
};
type Delivery = Envelope & { id: string; link_id: string; destination: string };
type Reply = { reference: string };
export type GroupAudience = { thread: string; subjects: readonly string[] };
export type ChannelMedia = {
  filename: string;
  contentType: string;
  bytes: Buffer;
};
export type Outcome =
  "sent" | "denied" | "retry" | "uncertain" | "credential_rejected";

export type DeliveryResult = Outcome | { providerId: string };

export class ChannelCredentialRejected extends Error {}

// Domain processing writes through the supplied transaction. External delivery
// must reuse the delivery key across retries, including after a worker crashes.
export interface ChannelRuntime {
  process(
    tx: TenantTransaction,
    principal: Principal,
    event: ChannelEvent,
    installation: string,
  ): Promise<Reply | null>;
  renderAuthorized(
    tx: TenantTransaction,
    principal: Principal,
    reference: string,
    destination: string,
  ): Promise<
    | string
    | { text: string; group?: GroupAudience; media?: ChannelMedia }
    | null
  >;
  send(
    tenant: string,
    installation: string,
    credentialGeneration: number,
    destination: string,
    immutableKey: string,
    text: string,
    group?: GroupAudience,
    media?: ChannelMedia,
    notification?: boolean,
  ): Promise<DeliveryResult>;
}

const maxAttempts = 6;
const delay = (attempts: number) => Math.min(300, 2 ** (attempts + 2));
const encrypted = (tenant: string, installation: string) =>
  `channel-outbox:${tenant}:${installation}`;

async function suspendCredential(
  tx: TenantTransaction,
  tenant: string,
  installation: string,
  generation: number,
) {
  const suspended = await sql`update km.channel_installations set active=false,
    generation=generation+1 where id=${installation} and generation=${generation}
    and active returning id`.execute(tx);
  if (!suspended.rows.length) return;
  await sql`update km.channel_links set revoked_at=clock_timestamp()
    where installation_id=${installation} and revoked_at is null`.execute(tx);
  await audit(
    tx,
    tenant,
    null,
    "channel.credential.rejected",
    "success",
    installation,
  );
  await sql`select km.record_channel_notice(m.tenant_id,m.id,
    'channel-credential:'||${installation}||':'||${generation}::text,'security',true,null)
    from km.memberships m where m.admin and m.state='active'`.execute(tx);
}

async function linked(
  tx: TenantTransaction,
  envelope: Envelope,
  subject: string,
  link?: string,
  lock = false,
) {
  return (
    await sql<Principal>`
    select l.id link_id,l.member_id from km.channel_links l
    join km.channel_installations i on (i.tenant_id,i.id)=(l.tenant_id,l.installation_id)
    join km.memberships m on (m.tenant_id,m.id)=(l.tenant_id,l.member_id)
    join km.organizations o on o.tenant_id=l.tenant_id
    where i.id=${envelope.installation_id} and i.generation=${envelope.generation} and i.active
    and l.provider_subject=${subject} and l.revoked_at is null and l.expires_at>clock_timestamp()
    and (${link ?? null}::uuid is null or l.id=${link ?? null})
    and o.state='active' and m.state='active'
    and (m.guest_until is null or m.guest_until>clock_timestamp())
    and (not (m.admin or o.require_mfa or km.member_requires_mfa(m.tenant_id,m.id)) or m.totp_secret is not null)
    ${lock ? sql`for share of i,l,m,o` : sql``}`.execute(tx)
  ).rows[0];
}

export class ChannelDelivery {
  constructor(
    private readonly db: Dependencies,
    private readonly runtime: ChannelRuntime,
  ) {}

  async queueNotification(tenant: string, permitted?: readonly string[]) {
    return this.db.inTenant(id(tenant), async (tx) => {
      const row = (
        await sql<{
          id: string;
          member_id: string;
          category: string;
          cadence: string;
          available_at: Date;
          link_id: string;
          provider_subject: string;
          installation_id: string;
          generation: number;
        }>`select n.id,n.member_id,n.category,n.cadence,n.available_at,t.link_id,
        l.provider_subject,i.id installation_id,i.generation
        from km.channel_notifications n
        join km.channel_notification_targets t using (tenant_id,member_id,category)
        join km.notification_preferences p using (tenant_id,member_id,category)
        join km.channel_links l on (l.tenant_id,l.id)=(t.tenant_id,t.link_id)
        join km.channel_installations i on (i.tenant_id,i.id)=(l.tenant_id,l.installation_id)
        where (not ${permitted !== undefined} or i.id=any(${permitted ?? []}::uuid[]))
          and not n.queued_externally and n.read_at is null and n.available_at<=clock_timestamp()
          and (n.critical or p.enabled) and l.member_id=n.member_id and l.revoked_at is null
          and l.expires_at>clock_timestamp() and l.provider_subject is not null and i.active
          and not exists(select from km.organizations o where o.tenant_id=n.tenant_id
            and (o.state<>'active' or o.billing_stage='read_only'))
        order by n.critical desc,n.available_at,n.id limit 1 for update of n skip locked`.execute(
          tx,
        )
      ).rows[0];
      if (!row) return false;
      const work = "km-notification:" + row.id;
      await sql`insert into km.channel_inbox
        (tenant_id,installation_id,provider_event_id,generation,payload,state,finished_at)
        values(${tenant},${row.installation_id},${work},${row.generation},'','done',clock_timestamp())`.execute(
        tx,
      );
      await sql`insert into km.channel_outbox
        (tenant_id,id,installation_id,provider_event_id,generation,link_id,destination,payload,expires_at)
        values(${tenant},${randomUUID()},${row.installation_id},${work},${row.generation},${row.link_id},
          ${row.provider_subject},${await seal(work, encrypted(tenant, row.installation_id))},
          clock_timestamp()+interval '1 day')`.execute(tx);
      await sql`update km.channel_notifications set queued_externally=true
        where id=${row.id}`.execute(tx);
      return true;
    });
  }

  async processNext(tenant: string, permitted?: readonly string[]) {
    return this.db.inTenant(id(tenant), async (tx) => {
      const row = (
        await sql<
          Envelope & { expired: boolean }
        >`select installation_id,provider_event_id,attempts,generation,payload,
          received_at<=clock_timestamp()-interval '24 hours' expired
        from km.channel_inbox where state='pending' and due_at<=clock_timestamp()
          and (not ${permitted !== undefined} or installation_id=any(${permitted ?? []}::uuid[]))
        order by due_at,installation_id,provider_event_id limit 1 for update skip locked`.execute(
          tx,
        )
      ).rows[0];
      if (!row) return false;
      const { installation_id: installation, provider_event_id: eventId } = row;
      if (row.expired) {
        await sql`update km.channel_inbox set state='denied',payload='',
          finished_at=clock_timestamp()
          where installation_id=${installation} and provider_event_id=${eventId}`.execute(
          tx,
        );
        return true;
      }
      let state = "denied";
      await sql`savepoint channel_process`.execute(tx);
      try {
        const event = JSON.parse(
          await unseal(row.payload, `channel-inbox:${tenant}:${installation}`),
        ) as ChannelEvent;
        const principal = await linked(tx, row, event.senderRef);
        if (principal) {
          const reply = await this.runtime.process(
            tx,
            principal,
            event,
            installation,
          );
          if (reply) {
            await sql`insert into km.channel_outbox
              (tenant_id,id,installation_id,provider_event_id,generation,link_id,destination,payload,expires_at)
              values(${tenant},${randomUUID()},${installation},${eventId},${row.generation},${principal.link_id},
              ${event.senderRef},${await seal(reply.reference, encrypted(tenant, installation))},
              clock_timestamp()+interval '1 hour') on conflict do nothing`.execute(
              tx,
            );
          }
          state = "done";
        }
      } catch (error) {
        await sql`rollback to savepoint channel_process`.execute(tx);
        if (error instanceof ChannelCredentialRejected) {
          await suspendCredential(tx, tenant, installation, row.generation);
        } else {
          state = row.attempts + 1 >= maxAttempts ? "dead" : "pending";
        }
      }
      await sql`release savepoint channel_process`.execute(tx);
      await sql`update km.channel_inbox set state=${state},attempts=attempts+1,
        due_at=clock_timestamp()+make_interval(secs=>${delay(row.attempts)}),
        finished_at=case when ${state}<>'pending' then clock_timestamp() end,
        payload=case when ${state} in ('done','denied') then '' else payload end
        where installation_id=${installation} and provider_event_id=${eventId}`.execute(
        tx,
      );
      return true;
    });
  }

  async sweep(tenant: string) {
    return this.db.inTenant(id(tenant), async (tx) => {
      await sql`update km.channel_outbox set payload='',
        state=case when state='pending' then 'denied' else state end,
        finished_at=coalesce(finished_at,clock_timestamp())
        where expires_at<=clock_timestamp() and state<>'sending' and payload<>''`.execute(
        tx,
      );
      await sql`update km.channel_inbox set payload='',
        state=case when state='pending' then 'denied' else state end,
        finished_at=coalesce(finished_at,clock_timestamp())
        where received_at<=clock_timestamp()-interval '24 hours' and payload<>''`.execute(
        tx,
      );
      await sql`update km.channel_inbox set sender_digest=null,provider_occurred_at=null
        where provider_occurred_at<=clock_timestamp()-interval '24 hours'`.execute(
        tx,
      );
      await sql`delete from km.channel_confirmations where expires_at<=clock_timestamp()`.execute(
        tx,
      );
      await sql`delete from km.channel_contribution_proofs where expires_at<=clock_timestamp()`.execute(
        tx,
      );
    });
  }

  async sendNext(tenant: string, permitted?: readonly string[]) {
    const fence = randomUUID();
    const claimed = await this.db.inTenant(id(tenant), async (tx) => {
      await sql`with expired as (
        update km.channel_outbox set state='uncertain',finished_at=clock_timestamp(),
          send_fence=null,send_until=null,attempts=attempts+1
          where state='sending' and send_until<=clock_timestamp()
          returning tenant_id,id
      )
      insert into km.channel_delivery_attempts(tenant_id,delivery_id,attempt,outcome,duration_ms)
      select e.tenant_id,e.id,coalesce(max(a.attempt),0)+1,'uncertain',0
      from expired e left join km.channel_delivery_attempts a
        on (a.tenant_id,a.delivery_id)=(e.tenant_id,e.id)
      group by e.tenant_id,e.id`.execute(tx);
      const candidate = (
        await sql<{
          id: string;
          installation_id: string;
          generation: number;
        }>`
        select o.id,o.installation_id,o.generation from km.channel_outbox o
        where o.state='pending' and o.due_at<=clock_timestamp()
          and (not ${permitted !== undefined} or o.installation_id=any(${permitted ?? []}::uuid[]))
          and not exists(select 1 from km.channel_outbox peer
            where peer.installation_id=o.installation_id and peer.state='sending')
        order by o.due_at,o.id limit 1 for update of o skip locked`.execute(tx)
      ).rows[0];
      if (!candidate) return undefined;
      const slot = (
        await sql<{ locked: boolean }>`
        select pg_try_advisory_xact_lock(71189032,hashtext(${tenant}||':'||${candidate.installation_id})) locked`.execute(
          tx,
        )
      ).rows[0];
      if (!slot?.locked) return undefined;
      // Keep the circuit open until a single probe succeeds. A failed probe
      // moves the cooldown forward even after the earlier failures age out.
      const circuit = (
        await sql<{ resume_at: Date }>`with recent as (
          select a.outcome,a.occurred_at from km.channel_delivery_attempts a
          join km.channel_outbox o on (o.tenant_id,o.id)=(a.tenant_id,a.delivery_id)
          where o.tenant_id=${tenant} and o.installation_id=${candidate.installation_id}
            and o.generation=${candidate.generation} and a.outcome in ('retry','uncertain','sent')
          order by a.occurred_at desc,a.delivery_id,a.attempt desc limit 5
        )
        select max(occurred_at)+interval '1 minute' resume_at from recent
        having count(*)=5 and bool_and(outcome<>'sent')
          and max(occurred_at)+interval '1 minute'>clock_timestamp()`.execute(
          tx,
        )
      ).rows[0];
      if (circuit) {
        await sql`update km.channel_outbox set due_at=greatest(due_at,${circuit.resume_at})
          where id=${candidate.id}`.execute(tx);
        return undefined;
      }
      return (
        await sql<{
          id: string;
        }>`update km.channel_outbox o set state='sending',send_fence=${fence},
        send_until=clock_timestamp()+interval '2 minutes' where o.id=${candidate.id}
        and not exists(select 1 from km.channel_outbox peer
          where peer.installation_id=o.installation_id and peer.state='sending') returning o.id`.execute(
          tx,
        )
      ).rows[0];
    });
    if (!claimed) return false;
    // Persist the attempt before touching the provider. A lost process must
    // leave uncertainty visible, even when the provider has no deduplication.
    return this.db.inTenant(tenant, async (tx) => {
      const row = (
        await sql<Delivery & { expired: boolean }>`
        select *,expires_at<=clock_timestamp() expired from km.channel_outbox
        where id=${claimed.id} and send_fence=${fence} and state='sending'
        and send_until>clock_timestamp() for update`.execute(tx)
      ).rows[0];
      if (!row) return false;
      const started = performance.now();
      let outcome: Outcome = "denied";
      let providerId: string | undefined;
      let transferredBytes = 0;
      await sql`savepoint channel_send`.execute(tx);
      try {
        const principal =
          !row.expired && (await linked(tx, row, row.destination, row.link_id));
        if (principal) {
          const reference = await unseal(
            row.payload,
            encrypted(tenant, row.installation_id),
          );
          const mediaEpoch = reference.startsWith("km-media:")
            ? (
                await sql<{ epoch: string }>`select policy_epoch::text epoch
                  from km.organizations where tenant_id=${tenant}`.execute(tx)
              ).rows[0]?.epoch
            : undefined;
          const text = await this.runtime.renderAuthorized(
            tx,
            principal,
            reference,
            row.destination,
          );
          if (text !== null) {
            transferredBytes =
              typeof text === "string"
                ? Buffer.byteLength(text)
                : (text.media?.bytes.length ?? Buffer.byteLength(text.text));
          }
          let authorized =
            text !== null &&
            !!(await linked(tx, row, row.destination, row.link_id, true));
          if (authorized && text && typeof text !== "string" && text.media) {
            const epoch = (
              await sql<{ epoch: string }>`select policy_epoch::text epoch
                from km.organizations where tenant_id=${tenant}`.execute(tx)
            ).rows[0]?.epoch;
            authorized = !!epoch && epoch === mediaEpoch;
          }
          if (text !== null && authorized) {
            const result = await this.runtime.send(
              tenant,
              row.installation_id,
              row.generation,
              row.destination,
              row.id,
              typeof text === "string" ? text : text.text,
              typeof text === "string" ? undefined : text.group,
              typeof text === "string" ? undefined : text.media,
              reference.startsWith("km-notification:"),
            );
            if (typeof result === "string") outcome = result;
            else {
              outcome = "sent";
              providerId = result.providerId;
            }
          }
        }
      } catch {
        await sql`rollback to savepoint channel_send`.execute(tx);
        outcome = "uncertain";
      }
      await sql`release savepoint channel_send`.execute(tx);
      if (outcome === "credential_rejected") {
        await suspendCredential(
          tx,
          tenant,
          row.installation_id,
          row.generation,
        );
        outcome = "denied";
      }
      const state =
        outcome === "retry"
          ? row.attempts + 1 >= maxAttempts
            ? "dead"
            : "pending"
          : outcome;
      await sql`insert into km.channel_delivery_attempts(tenant_id,delivery_id,attempt,outcome,duration_ms,transferred_bytes)
        select ${tenant},${row.id},coalesce(max(attempt),0)+1,${outcome},${Math.round(performance.now() - started)},
        ${outcome === "sent" ? transferredBytes : 0}
        from km.channel_delivery_attempts where delivery_id=${row.id}`.execute(
        tx,
      );
      await sql`update km.channel_outbox set state=${state},attempts=attempts+1,send_fence=null,send_until=null,
        provider_status=case when ${state}='sent' then coalesce(provider_status,'accepted') else provider_status end,
        provider_ref=coalesce(${providerId ?? null},provider_ref),
        due_at=clock_timestamp()+make_interval(secs=>${delay(row.attempts)}),
        finished_at=case when ${state}<>'pending' then clock_timestamp() end,
        payload=case when ${state} in ('sent','denied') then '' else payload end
        where id=${row.id}`.execute(tx);
      return true;
    });
  }
}

export async function retryDelivery(
  tx: TenantTransaction,
  tenant: string,
  member: string,
  delivery: string,
) {
  const changed =
    await sql`update km.channel_outbox set state='pending',due_at=clock_timestamp(),
      finished_at=null,attempts=0,provider_status=null where id=${id(delivery)} and state='dead'
      and payload<>'' and expires_at>clock_timestamp() returning id`.execute(
      tx,
    );
  if (!changed.rows.length) return false;
  await audit(
    tx,
    tenant,
    member,
    "channel.delivery.retry",
    "success",
    delivery,
  );
  return true;
}
