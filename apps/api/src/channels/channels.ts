import { EditorStore } from "../editor/store.js";
import { ChannelConversations } from "./conversation.js";
import {
  ChannelDelivery,
  retryDelivery,
  type GroupAudience,
  type ChannelMedia,
  type Outcome,
  type DeliveryResult,
} from "./delivery.js";
import { notificationCategories } from "./notifications.js";
import { randomBytes, randomUUID } from "node:crypto";
import { sql, type TenantTransaction } from "@km/foundation";
import {
  localMember,
  requireEnrollment,
  requireStepUp,
} from "../identity/policy.js";
import {
  IdentityError,
  digest,
  id,
  seal,
  string,
  unseal,
} from "../identity/security.js";
import { audit, type Sessions } from "../identity/sessions.js";

export type Provider = "whatsapp" | "teams" | "slack";
export type ChannelRoute = {
  conversationId: string;
  botId: string;
  activityId: string;
};

export type ChannelEvent = {
  providerEventId: string;
  senderRef: string;
  threadId: string;
  type: "message" | "link" | "action" | "receipt" | "uninstall";
  attachmentRefs: string[];
  text: string;
  direct?: boolean;
  occurredAt?: number;
  route?: ChannelRoute;
  receipt?: {
    deliveryId?: string;
    providerRef?: string;
    status: "accepted" | "delivered" | "read" | "failed";
  };
};

// Only registered server-side adapters may produce verified events.
export interface ChannelAdapter {
  verify(
    raw: Buffer,
    headers: Readonly<Record<string, string>>,
    credential: string,
  ): Promise<ChannelEvent | ChannelEvent[]>;
  challenge?(query: URLSearchParams, credential: string): string;
  validateCredential?(credential: string): void;
  sendTemplate?(
    credential: string,
    destination: string,
    immutableKey: string,
  ): Promise<Outcome>;
  test(credential: string): Promise<void>;
  fetchAttachment?(
    credential: string,
    attachmentRef: string,
    signal: AbortSignal,
  ): Promise<{ filename: string; contentType: string; bytes: Buffer }>;
  readAudience?(
    credential: string,
    thread: string,
    signal: AbortSignal,
  ): Promise<readonly string[]>;
  // The provider must compare the live audience with the supplied set before sending.
  sendGroup?(
    credential: string,
    audience: GroupAudience,
    immutableKey: string,
    text: string,
    signal: AbortSignal,
  ): Promise<DeliveryResult>;
  sendMedia?(
    credential: string,
    destination: string,
    immutableKey: string,
    media: ChannelMedia,
    signal: AbortSignal,
    route?: ChannelRoute,
  ): Promise<DeliveryResult>;
  // Adapters own provider deadlines and return uncertain if delivery may have
  // happened and the provider cannot deduplicate the immutable key.
  send(
    credential: string,
    destination: string,
    immutableKey: string,
    text: string,
    route?: ChannelRoute,
  ): Promise<DeliveryResult>;
}

const cadenceOptions = ["immediate", "daily", "weekly"];
const channelKey = (tenant: string, installation: string) =>
  `channel-credential:${tenant}:${installation}`;
const publicInstallation = sql`id,provider,name,active,generation,link_days,distribution`;

export class Channels {
  constructor(
    private readonly sessions: Sessions,
    private readonly adapters: Readonly<
      Partial<Record<Provider, ChannelAdapter>>
    > = {},
    private readonly approvedWhatsApp?: ReadonlySet<string>,
    private readonly approvedTemplates?: ReadonlySet<string>,
    private readonly approvedTeams?: ReadonlySet<string>,
  ) {
    this.delivery = new ChannelDelivery(
      sessions.dependencies,
      new ChannelConversations(
        sessions,
        async (
          tenant,
          installation,
          generation,
          destination,
          key,
          text,
          group,
          media,
          notification,
        ) => {
          const record = await this.installation(tenant, installation);
          const adapter = record && this.adapters[record.provider];
          if (!record || record.generation !== generation || !adapter)
            return "denied";
          const credential = await unseal(
            record.credential,
            channelKey(tenant, installation),
          );
          if (record.provider === "whatsapp") {
            const open = await this.sessions.dependencies.inTenant(
              tenant,
              async (tx) =>
                (
                  await sql`select 1 from km.channel_inbox
                    where installation_id=${installation} and generation=${generation}
                      and sender_digest=${digest(tenant + ":" + installation + ":" + destination)}
                      and provider_occurred_at>clock_timestamp()-interval '24 hours'
                      and provider_occurred_at<=clock_timestamp() limit 1`.execute(
                    tx,
                  )
                ).rows.length > 0,
            );
            if (!open) {
              if (
                !notification ||
                !adapter.sendTemplate ||
                !this.approvedTemplates?.has(tenant + "/" + installation)
              )
                return "denied";
              return adapter.sendTemplate(credential, destination, key);
            }
          }
          const route =
            record.provider === "teams"
              ? await this.teamsRoute(
                  tenant,
                  installation,
                  generation,
                  destination,
                )
              : undefined;
          if (record.provider === "teams" && !group && !route) return "denied";
          if (media) {
            if (!adapter.sendMedia) return "denied";
            return adapter.sendMedia(
              credential,
              destination,
              key,
              media,
              AbortSignal.timeout(10000),
              route,
            );
          }
          if (group) {
            if (!adapter.sendGroup) return "denied";
            return adapter.sendGroup(
              credential,
              group,
              key,
              text,
              AbortSignal.timeout(5000),
            );
          }
          return adapter.send(
            credential,
            destination,
            key,
            text,
            notification && route ? { ...route, activityId: "" } : route,
          );
        },
        async (tenant, installation, reference) => {
          const record = await this.installation(tenant, installation);
          const adapter = record && this.adapters[record.provider];
          if (!record || !adapter?.fetchAttachment)
            throw new IdentityError(409);
          return adapter.fetchAttachment(
            await unseal(record.credential, channelKey(tenant, installation)),
            reference,
            AbortSignal.timeout(5000),
          );
        },
        async (tenant, installation, thread) => {
          const record = await this.installation(tenant, installation);
          const adapter = record && this.adapters[record.provider];
          if (!record || !adapter?.readAudience || !adapter.sendGroup)
            return null;
          return adapter.readAudience(
            await unseal(record.credential, channelKey(tenant, installation)),
            thread,
            AbortSignal.timeout(5000),
          );
        },
      ),
    );
  }

  readonly delivery: ChannelDelivery;

  start() {
    const approvals =
      this.approvedWhatsApp || this.approvedTeams
        ? [...(this.approvedWhatsApp ?? []), ...(this.approvedTeams ?? [])]
        : undefined;
    if (!Object.keys(this.adapters).length || approvals?.length === 0)
      return () => {};
    let stopped = false;
    let timer: NodeJS.Timeout | undefined;
    const drain = async () => {
      try {
        const tenants = await sql<{
          tenant_id: string;
        }>`select tenant_id from km.channel_due_tenants()`.execute(
          this.sessions.dependencies.database,
        );
        for (const { tenant_id } of tenants.rows) {
          if (stopped) break;
          const permitted = approvals
            ? approvals
                .filter((key) => key.startsWith(tenant_id + "/"))
                .map((key) => id(key.slice(tenant_id.length + 1)))
            : undefined;
          if (permitted?.length === 0) continue;
          try {
            await this.delivery.sweep(tenant_id);
            await this.delivery.processNext(tenant_id, permitted);
            await this.delivery.queueNotification(tenant_id, permitted);
            await this.delivery.sendNext(tenant_id, permitted);
          } catch {
            console.warn(
              JSON.stringify({
                service: "channels",
                event: "tenant_drain_failed",
              }),
            );
          }
        }
      } catch {
        console.warn(
          JSON.stringify({ service: "channels", event: "queue_poll_failed" }),
        );
      } finally {
        if (!stopped) timer = setTimeout(() => void drain(), 1000).unref();
      }
    };
    timer = setTimeout(() => void drain(), 1000).unref();
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }

  private installation(tenant: string, installation: string, active = true) {
    return this.sessions.dependencies.inTenant(
      tenant,
      async (tx) =>
        (
          await sql<{
            provider: Provider;
            generation: number;
            credential: string;
          }>`
        select i.provider,i.generation,i.credential from km.channel_installations i
        join km.organizations o on o.tenant_id=i.tenant_id
        where i.id=${installation} and (not ${active} or i.active) and o.state='active'
          and (not ${active} or i.provider<>'whatsapp' or ${this.approvedWhatsApp === undefined || this.approvedWhatsApp.has(tenant + "/" + installation)})
          and (not ${active} or i.provider<>'teams' or ${this.approvedTeams === undefined || this.approvedTeams.has(tenant + "/" + installation)})`.execute(
            tx,
          )
        ).rows[0],
    );
  }

  private teamsRoute(
    tenant: string,
    installation: string,
    generation: number,
    destination: string,
  ) {
    return this.sessions.dependencies.inTenant(
      tenant,
      async (tx) =>
        (
          await sql<ChannelRoute>`select conversation_id as "conversationId",
          bot_id as "botId",activity_id as "activityId" from km.teams_routes
          where installation_id=${installation} and generation=${generation}
            and sender_ref=${destination} and revoked=false`.execute(tx)
        ).rows[0],
    );
  }

  async challenge(
    tenant: string,
    installation: string,
    query: URLSearchParams,
  ) {
    tenant = id(tenant);
    installation = id(installation);
    const config = await this.installation(tenant, installation, false);
    const adapter = config && this.adapters[config.provider];
    if (!config || !adapter?.challenge) throw new IdentityError(404);
    await this.sessions.limit(tenant, "channel-challenge:" + installation, 30);
    return adapter.challenge(
      query,
      await unseal(config.credential, channelKey(tenant, installation)),
    );
  }

  async receive(
    tenant: string,
    installation: string,
    raw: Buffer,
    headers: Readonly<Record<string, string>>,
  ) {
    tenant = id(tenant);
    installation = id(installation);
    if (raw.length > 1048576) throw new IdentityError(400);
    const config = await this.installation(tenant, installation);
    const adapter = config && this.adapters[config.provider];
    if (!config || !adapter) throw new IdentityError(404);
    const verified = await adapter.verify(
      raw,
      headers,
      await unseal(config.credential, channelKey(tenant, installation)),
    );
    await this.sessions.limit(tenant, "channel:" + installation, 120);
    const events = Array.isArray(verified) ? verified : [verified];
    if (events.length > 100) throw new IdentityError(400);
    for (const event of events) {
      string(event.providerEventId, 240);
      if (event.providerEventId.startsWith("km-notification:"))
        throw new IdentityError(400);
      string(event.senderRef, 240);
      string(event.threadId, 240);
    }
    return this.sessions.dependencies.inTenant(tenant, async (tx) => {
      const live = await sql<{
        billing_stage: string;
      }>`select o.billing_stage from km.channel_installations i join km.organizations o using (tenant_id)
        where i.id=${installation} and i.active and i.generation=${config.generation}
        and o.state='active' for share of i,o`.execute(tx);
      if (!live.rows.length) throw new IdentityError(403);
      // Nobody new joins a channel while the company may only read.
      const reading = live.rows[0]!.billing_stage === "read_only";
      let inserted = false;
      for (const event of events) {
        const saved =
          await sql`insert into km.channel_inbox(tenant_id,installation_id,provider_event_id,generation,payload,state,sender_digest,provider_occurred_at)
        values(${tenant},${installation},${event.providerEventId},${config.generation},
        ${await seal(JSON.stringify(event.type === "link" ? { ...event, text: "" } : event), `channel-inbox:${tenant}:${installation}`)},${event.type === "link" || event.type === "receipt" || event.type === "uninstall" ? "done" : "pending"},
        ${event.occurredAt === undefined ? null : digest(tenant + ":" + installation + ":" + event.senderRef)},
        ${event.occurredAt === undefined ? null : new Date(event.occurredAt)})
        on conflict do nothing returning provider_event_id`.execute(tx);
        if (saved.rows.length) inserted = true;
        if (
          saved.rows.length &&
          config.provider === "teams" &&
          event.route &&
          event.occurredAt !== undefined
        ) {
          const routed = await sql`insert into km.teams_routes as existing
            (tenant_id,installation_id,generation,sender_ref,conversation_id,bot_id,activity_id,observed_at,revoked)
            values(${tenant},${installation},${config.generation},${event.senderRef},
              ${event.route.conversationId},${event.route.botId},${event.route.activityId},
              ${new Date(event.occurredAt)},${event.type === "uninstall"})
            on conflict(tenant_id,installation_id,sender_ref) do update set
              generation=excluded.generation,conversation_id=excluded.conversation_id,
              bot_id=excluded.bot_id,activity_id=excluded.activity_id,
              observed_at=excluded.observed_at,revoked=excluded.revoked
            where existing.generation<>excluded.generation or
              existing.observed_at<excluded.observed_at returning sender_ref`.execute(
            tx,
          );
          if (event.type === "uninstall" && routed.rows.length) {
            await sql`update km.channel_links set revoked_at=clock_timestamp()
              where installation_id=${installation} and provider_subject=${event.senderRef}
                and revoked_at is null`.execute(tx);
            await audit(
              tx,
              tenant,
              null,
              "channel.teams.uninstall",
              "success",
              installation,
            );
          }
          if (!routed.rows.length && event.type === "link") continue;
        }
        if (saved.rows.length && event.type === "link" && !reading)
          await this.claim(tx, tenant, installation, event);
        if (saved.rows.length && event.type === "receipt") {
          const receipt = event.receipt;
          if (
            !receipt ||
            !["accepted", "delivered", "read", "failed"].includes(
              receipt.status,
            )
          )
            throw new IdentityError(400);
          let delivery = receipt.deliveryId
            ? id(receipt.deliveryId)
            : undefined;
          if (!delivery && config.provider === "teams" && receipt.providerRef) {
            delivery = (
              await sql<{ id: string }>`select id from km.channel_outbox
                where installation_id=${installation} and generation=${config.generation}
                  and destination=${event.senderRef} and provider_ref=${string(receipt.providerRef, 240)}`.execute(
                tx,
              )
            ).rows[0]?.id;
          }
          if (!delivery) continue;
          if (receipt.status === "failed") {
            // A failure receipt has no attempt identifier. It cannot prove that
            // an uncertain delivery with this stable key is safe to resend.
            await sql`update km.channel_outbox set provider_status='failed'
            where id=${delivery} and installation_id=${installation}
              and generation=${config.generation} and destination=${event.senderRef} and state='sent'
              and provider_status='accepted'`.execute(tx);
          } else {
            await sql`update km.channel_outbox set provider_status=${receipt.status},
            state='sent',payload='',send_fence=null,send_until=null,
            finished_at=coalesce(finished_at,clock_timestamp())
            where id=${delivery} and installation_id=${installation}
              and generation=${config.generation} and destination=${event.senderRef}
              and (state in ('sent','uncertain','sending')
                or (state in ('pending','dead') and attempts>0))
              and (provider_status is null
                or (provider_status in ('accepted','failed') and ${receipt.status}<>'accepted')
                or (provider_status='delivered' and ${receipt.status}='read'))`.execute(
              tx,
            );
          }
        }
      }
      return { accepted: true, duplicate: !inserted };
    });
  }

  private async claim(
    tx: TenantTransaction,
    tenant: string,
    installation: string,
    event: ChannelEvent,
  ) {
    // Serialize replacement/claim for this installation to preserve subject uniqueness.
    await sql`select pg_advisory_xact_lock(hashtext(${tenant}),hashtext(${installation}))`.execute(
      tx,
    );
    await sql`update km.channel_links set revoked_at=now()
      where installation_id=${installation} and provider_subject=${event.senderRef}
      and revoked_at is null and expires_at<=now()`.execute(tx);
    const updated = await sql<{ id: string; member_id: string }>`
      update km.channel_links l set provider_subject=${event.senderRef},
      expires_at=now()+make_interval(days=>i.link_days)
      from km.channel_installations i,km.memberships m
      where (i.tenant_id,i.id)=(l.tenant_id,l.installation_id)
      and (m.tenant_id,m.id)=(l.tenant_id,l.member_id)
      and l.installation_id=${installation} and l.proof_digest=${digest(event.text)}
      and l.proof_until>now() and l.revoked_at is null and l.provider_subject is null
      and m.state='active' and (m.guest_until is null or m.guest_until>now())
      and not exists(select 1 from km.channel_links used where used.installation_id=l.installation_id
      and used.provider_subject=${event.senderRef} and used.revoked_at is null)
      returning l.id,l.member_id`.execute(tx);
    const link = updated.rows[0];
    if (link)
      await audit(
        tx,
        tenant,
        link.member_id,
        "channel.link.claim",
        "success",
        link.id,
      );
  }

  dispatch(
    auth: unknown,
    method: string,
    path: string,
    body: Record<string, unknown>,
  ) {
    return this.sessions.withActor(auth, async (tx, tenant, actor) => {
      const member = localMember(actor);
      requireEnrollment(actor);
      const jump = /^\/v1\/channels\/turn-links\/([^/]+)$/.exec(path);
      if (jump && method === "GET") {
        const turn = id(jump[1]);
        const row = (
          await sql<{ conversation_id: string }>`
          select t.conversation_id from km.conversation_turns t
          join km.conversations c on (c.tenant_id,c.id)=(t.tenant_id,t.conversation_id)
          join km.channel_links l on (l.tenant_id,l.id)=(t.tenant_id,t.channel_link_id)
          join km.channel_installations i on (i.tenant_id,i.id)=(l.tenant_id,l.installation_id)
          where t.id=${turn} and t.origin<>'web' and c.owner_id=${member.id}
            and l.member_id=${member.id} and l.revoked_at is null
            and l.expires_at>clock_timestamp() and i.active
            and c.deleted_at is null and t.created_at>clock_timestamp()-interval '1 hour'`.execute(
            tx,
          )
        ).rows[0];
        if (!row) throw new IdentityError(404);
        return { conversationId: row.conversation_id };
      }
      if (path === "/v1/deliveries/media-usage" && method === "GET") {
        if (!member.admin) throw new IdentityError(403);
        return (
          await sql`select operation,unit_type,count(*)::integer operations,
            sum(units)::text units,sum(input_bytes)::text input_bytes,
            sum(output_bytes)::text output_bytes,sum(duration_ms)::text duration_ms
            from km.channel_media_usage where occurred_at>=clock_timestamp()-interval '30 days'
            group by operation,unit_type order by operation,unit_type`.execute(
            tx,
          )
        ).rows;
      }
      const delivery =
        /^\/v1\/deliveries(?:\/([^/]+)\/(retry|attempts))?$/.exec(path);
      if (delivery) {
        if (!member.admin) throw new IdentityError(403);
        if (method !== "GET") requireStepUp(member);
        if (method === "GET" && !delivery[1]) {
          return (
            await sql`select 'inbox' kind,state,count(*)::integer count,
            min(due_at) filter (where state='pending') oldest_due from km.channel_inbox group by state
            union all
            select 'outbox',state,count(*)::integer,
            min(due_at) filter (where state='pending') from km.channel_outbox group by state`.execute(
              tx,
            )
          ).rows;
        }
        if (method === "GET" && delivery[1] && delivery[2] === "attempts") {
          const key = id(delivery[1]);
          const entry = (
            await sql`select id,state,provider_status,attempts from km.channel_outbox where id=${key}`.execute(
              tx,
            )
          ).rows[0];
          if (!entry) throw new IdentityError(404);
          const attempts = (
            await sql`select attempt,outcome,duration_ms,transferred_bytes,occurred_at
            from km.channel_delivery_attempts where delivery_id=${key} order by attempt desc limit 100`.execute(
              tx,
            )
          ).rows;
          return { delivery: entry, attempts };
        }
        if (method === "POST" && delivery[1] && delivery[2] === "retry") {
          if (!(await retryDelivery(tx, tenant, member.id, delivery[1])))
            throw new IdentityError(404);
          return { queued: true };
        }
        throw new IdentityError(404);
      }
      const contribution = /^\/v1\/channel-links\/([^/]+)\/contributions$/.exec(
        path,
      );
      if (contribution && method === "POST") {
        requireStepUp(member);
        const link = id(contribution[1]);
        const attachment = id(body.attachmentId);
        const space = id(body.spaceId);
        const title = string(body.title, 120);
        await new EditorStore(tx, tenant, actor).require("content.edit", space);
        const proof = randomBytes(32).toString("base64url");
        const saved = await sql`insert into km.channel_contribution_proofs
          (tenant_id,link_id,proof_digest,attachment_id,space_id,title,expires_at)
          select l.tenant_id,l.id,${digest(proof)},a.id,${space},${title},clock_timestamp()+interval '5 minutes'
          from km.channel_links l join km.channel_installations i on (i.tenant_id,i.id)=(l.tenant_id,l.installation_id)
          join km.conversations c on c.tenant_id=l.tenant_id and c.owner_id=l.member_id
          join km.conversation_attachments a on (a.tenant_id,a.conversation_id)=(c.tenant_id,c.id)
          where l.id=${link} and l.member_id=${member.id} and i.active and l.revoked_at is null
            and l.provider_subject is not null and l.expires_at>clock_timestamp()
            and a.id=${attachment} and a.expires_at>clock_timestamp() and c.deleted_at is null
          returning link_id`.execute(tx);
        if (!saved.rows.length) throw new IdentityError(404);
        await audit(
          tx,
          tenant,
          member.id,
          "channel.contribution.issue",
          "success",
          attachment,
        );
        return { proof, expiresIn: 300 };
      }
      const approval = /^\/v1\/channel-links\/([^/]+)\/approvals$/.exec(path);
      if (approval && method === "POST") {
        requireStepUp(member);
        if (typeof body.approved !== "boolean") throw new IdentityError(400);
        const link = id(approval[1]);
        const page = id(body.pageId);
        const review = id(body.reviewId);
        const proof = randomBytes(32).toString("base64url");
        const store = new EditorStore(tx, tenant, actor);
        await store.require("content.approve", page);
        const saved = await sql`insert into km.channel_confirmations
          (tenant_id,link_id,proof_digest,review_page_id,review_id,approved,expires_at)
          select l.tenant_id,l.id,${digest(proof)},r.page_id,r.id,${body.approved},clock_timestamp()+interval '5 minutes'
          from km.channel_links l join km.channel_installations i on (i.tenant_id,i.id)=(l.tenant_id,l.installation_id)
          join km.editor_reviews r on r.tenant_id=l.tenant_id and r.reviewer_id=l.member_id
          where l.id=${link} and l.member_id=${member.id} and i.active
            and l.provider_subject is not null and l.revoked_at is null and l.expires_at>clock_timestamp()
            and r.id=${review} and r.page_id=${page} and r.status='pending' returning link_id`.execute(
          tx,
        );
        if (!saved.rows.length) throw new IdentityError(404);
        await audit(
          tx,
          tenant,
          member.id,
          "channel.review.issue",
          "success",
          review,
        );
        return { proof, expiresIn: 300 };
      }
      const continuation = /^\/v1\/channel-links\/([^/]+)\/continuations$/.exec(
        path,
      );
      if (continuation && method === "POST") {
        requireStepUp(member);
        const link = id(continuation[1]);
        const conversation = id(body.conversationId);
        const proof = randomBytes(32).toString("base64url");
        const saved = await sql`insert into km.channel_confirmations
          (tenant_id,link_id,proof_digest,conversation_id,expires_at)
          select l.tenant_id,l.id,${digest(proof)},c.id,clock_timestamp()+interval '5 minutes'
          from km.channel_links l join km.channel_installations i
            on (i.tenant_id,i.id)=(l.tenant_id,l.installation_id)
          join km.conversations c on c.tenant_id=l.tenant_id and c.owner_id=l.member_id
          where l.id=${link} and l.member_id=${member.id} and i.active
            and l.provider_subject is not null and l.revoked_at is null
            and l.expires_at>clock_timestamp() and c.id=${conversation} and c.deleted_at is null
          returning link_id`.execute(tx);
        if (!saved.rows.length) throw new IdentityError(404);
        await audit(
          tx,
          tenant,
          member.id,
          "channel.continuity.issue",
          "success",
          conversation,
        );
        return { proof, expiresIn: 300 };
      }
      const follow = /^\/v1\/notifications\/follows\/([^/]+)$/.exec(path);
      if (follow && (method === "PUT" || method === "DELETE")) {
        const page = id(follow[1]);
        if (method === "DELETE") {
          await sql`delete from km.notification_follows where member_id=${member.id} and page_id=${page}`.execute(
            tx,
          );
          return { followed: false };
        }
        await new EditorStore(tx, tenant, actor).require("content.read", page);
        const existing = (
          await sql`select 1 from km.wiki_pages where id=${page} and source_id is null and deleted_batch is null`.execute(
            tx,
          )
        ).rows[0];
        if (!existing) throw new IdentityError(404);
        await sql`insert into km.notification_follows(tenant_id,member_id,page_id)
          values(${tenant},${member.id},${page}) on conflict do nothing`.execute(
          tx,
        );
        return { followed: true };
      }
      const schedule =
        /^\/v1\/notification-preferences\/([^/]+)\/schedule$/.exec(path);
      if (schedule && (method === "GET" || method === "PUT")) {
        const category = schedule[1]!;
        if (!notificationCategories.includes(category))
          throw new IdentityError(404);
        if (method === "GET") {
          const saved = (
            await sql`select schedule_zone as timezone,schedule_hour as "hour",schedule_weekday as weekday
              from km.notification_preferences where member_id=${member.id} and category=${category}`.execute(
              tx,
            )
          ).rows[0];
          if (!saved) throw new IdentityError(404);
          return saved;
        }
        const { timezone, hour, weekday } = body;
        if (
          typeof timezone !== "string" ||
          timezone.length > 80 ||
          typeof hour !== "number" ||
          !Number.isInteger(hour) ||
          hour < 0 ||
          hour > 23 ||
          typeof weekday !== "number" ||
          !Number.isInteger(weekday) ||
          weekday < 1 ||
          weekday > 7
        )
          throw new IdentityError(400);
        const valid = (
          await sql`select name from pg_catalog.pg_timezone_names where name=${timezone}`.execute(
            tx,
          )
        ).rows[0];
        if (!valid) throw new IdentityError(400);
        const saved = (
          await sql`update km.notification_preferences set schedule_zone=${timezone},
            schedule_hour=${hour},schedule_weekday=${weekday}
            where member_id=${member.id} and category=${category}
            returning schedule_zone as timezone,schedule_hour as "hour",schedule_weekday as weekday`.execute(
            tx,
          )
        ).rows[0];
        if (!saved) throw new IdentityError(404);
        await sql`update km.channel_notifications
          set available_at=km.channel_notice_due(clock_timestamp(),cadence,${timezone},${hour}::smallint,${weekday}::smallint)
          where tenant_id=${tenant} and member_id=${member.id} and category=${category}
            and cadence in ('daily','weekly') and not critical and not queued_externally
            and read_at is null and available_at>clock_timestamp()`.execute(tx);
        return saved;
      }
      const target = /^\/v1\/notification-preferences\/([^/]+)\/delivery$/.exec(
        path,
      );
      if (target && (method === "PUT" || method === "DELETE")) {
        requireStepUp(member);
        const category = target[1]!;
        if (!notificationCategories.includes(category))
          throw new IdentityError(404);
        if (method === "PUT") {
          const link = id(body.linkId);
          const saved =
            await sql`insert into km.channel_notification_targets(tenant_id,member_id,category,link_id)
            select p.tenant_id,p.member_id,p.category,l.id from km.notification_preferences p
            join km.channel_links l on (l.tenant_id,l.member_id)=(p.tenant_id,p.member_id)
            join km.channel_installations i on (i.tenant_id,i.id)=(l.tenant_id,l.installation_id)
            where l.id=${link} and p.member_id=${member.id} and p.category=${category} and p.enabled
              and l.provider_subject is not null and l.revoked_at is null
              and l.expires_at>clock_timestamp() and i.active
            on conflict(tenant_id,member_id,category) do update set link_id=excluded.link_id
            returning link_id`.execute(tx);
          if (!saved.rows.length) throw new IdentityError(404);
          await audit(
            tx,
            tenant,
            member.id,
            "channel.notification.opt-in",
            "success",
            link,
          );
          return { category, linkId: link };
        }
        await sql`delete from km.channel_notification_targets where member_id=${member.id} and category=${category}`.execute(
          tx,
        );
        await audit(tx, tenant, member.id, "channel.notification.opt-out");
        return { category };
      }
      const route =
        /^\/v1\/(installations|channel-links|notification-preferences|notifications)(?:\/([^/]+))?(\/tests)?$/.exec(
          path,
        );
      if (!route) throw new IdentityError(404);
      const [, resource, key, test] = route;
      if (resource === "installations") {
        if (!member.admin) throw new IdentityError(403);
        if (method !== "GET") requireStepUp(member);
        if (method === "GET" && !test)
          return (
            await sql`select ${publicInstallation} from km.channel_installations
            where (${key ? id(key) : null}::uuid is null or id=${key ?? null})
            order by name,id limit 100`.execute(tx)
          ).rows;
        if (method === "POST" && !key) {
          const provider = body.provider;
          if (
            provider !== "whatsapp" &&
            provider !== "teams" &&
            provider !== "slack"
          )
            throw new IdentityError(400);
          const installation = randomUUID();
          const credential = string(body.credential, 8192);
          this.adapters[provider]?.validateCredential?.(credential);
          const secret = await seal(
            credential,
            channelKey(tenant, installation),
          );
          const days = body.linkDays ?? 30;
          if (
            typeof days !== "number" ||
            !Number.isInteger(days) ||
            days < 1 ||
            days > 30
          )
            throw new IdentityError(400);
          await sql`insert into km.channel_installations(tenant_id,id,provider,name,credential,link_days)
            values(${tenant},${installation},${provider},${string(body.name)},${secret},${days})`.execute(
            tx,
          );
          await audit(
            tx,
            tenant,
            member.id,
            "channel.installation.create",
            "success",
            installation,
          );
          return { id: installation, active: false };
        }
        if (!key) throw new IdentityError(404);
        const installation = id(key);
        const record = (
          await sql<{
            provider: Provider;
            credential: string;
          }>`select provider,credential
          from km.channel_installations where id=${installation} for update`.execute(
            tx,
          )
        ).rows[0];
        if (!record) throw new IdentityError(404);
        const adapter = this.adapters[record.provider];
        if (test && method === "POST") {
          if (!adapter) throw new IdentityError(409);
          await adapter.test(
            await unseal(record.credential, channelKey(tenant, installation)),
          );
          await audit(
            tx,
            tenant,
            member.id,
            "channel.installation.test",
            "success",
            installation,
          );
          return { verified: true };
        }
        if (test || !["PATCH", "DELETE"].includes(method))
          throw new IdentityError(404);
        if (body.active !== undefined && typeof body.active !== "boolean")
          throw new IdentityError(400);
        const activate = method === "PATCH" && body.active === true;
        if (
          activate &&
          (!(
            record.provider === "whatsapp"
              ? this.approvedWhatsApp
              : record.provider === "teams"
                ? this.approvedTeams
                : undefined
          )?.has(tenant + "/" + installation) ||
            !adapter ||
            body.credential !== undefined)
        )
          throw new IdentityError(409);
        if (activate)
          await adapter?.test(
            await unseal(record.credential, channelKey(tenant, installation)),
          );
        const proposed =
          body.credential === undefined ? null : string(body.credential, 8192);
        if (proposed) adapter?.validateCredential?.(proposed);
        const credential = proposed
          ? await seal(proposed, channelKey(tenant, installation))
          : null;
        const distribution = body.distribution;
        if (
          distribution !== undefined &&
          distribution !== "public" &&
          distribution !== "link" &&
          distribution !== "blocked"
        )
          throw new IdentityError(400);
        const pause =
          method === "DELETE" || body.active === false || credential !== null;
        const name = body.name === undefined ? null : string(body.name);
        await sql`update km.channel_installations set credential=coalesce(${credential},credential),
          name=coalesce(${name},name),
          distribution=coalesce(${distribution ?? null},distribution),
          active=case when ${pause} then false when ${activate} then true else active end,
          generation=generation+case when ${pause} then 1 else 0 end
          where id=${installation}`.execute(tx);
        if (pause)
          await sql`update km.channel_links set revoked_at=now()
          where installation_id=${installation} and revoked_at is null`.execute(
            tx,
          );
        await audit(
          tx,
          tenant,
          member.id,
          "channel.installation.change",
          "success",
          installation,
        );
        return { id: installation };
      }
      if (test) throw new IdentityError(404);
      if (resource === "channel-links") {
        if (method === "GET" && key === "options" && !test)
          return (
            await sql`select id,name,provider from km.channel_installations
            where tenant_id=${tenant} and active order by name,id limit 100`.execute(
              tx,
            )
          ).rows;
        if (method === "GET" && !key)
          return (
            await sql`select id,installation_id,provider_subject,proof_until,expires_at,revoked_at
            from km.channel_links where member_id=${member.id} order by proof_until desc limit 100`.execute(
              tx,
            )
          ).rows;
        requireStepUp(member);
        if (method === "POST" && !key) {
          const installation = id(body.installationId);
          const link = randomUUID();
          const proof = randomBytes(32).toString("base64url");
          const saved = await sql`insert into km.channel_links
            (tenant_id,id,installation_id,member_id,proof_digest,proof_until)
            select tenant_id,${link},id,${member.id},${digest(proof)},now()+interval '5 minutes'
            from km.channel_installations where id=${installation} and active for share returning id`.execute(
            tx,
          );
          if (!saved.rows.length) throw new IdentityError(404);
          await audit(
            tx,
            tenant,
            member.id,
            "channel.link.issue",
            "success",
            link,
          );
          return { id: link, proof, expiresIn: 300 };
        }
        if (method === "DELETE" && key) {
          const link = id(key);
          const saved =
            await sql`update km.channel_links set revoked_at=coalesce(revoked_at,now())
            where id=${link} and (member_id=${member.id} or ${member.admin}) returning id`.execute(
              tx,
            );
          if (!saved.rows.length) throw new IdentityError(404);
          await audit(
            tx,
            tenant,
            member.id,
            "channel.link.revoke",
            "success",
            link,
          );
          return { id: link };
        }
      }
      if (resource === "notification-preferences") {
        if (method === "GET" && !key)
          return (
            await sql`select category,enabled,cadence from km.notification_preferences
            where member_id=${member.id} order by category`.execute(tx)
          ).rows;
        if (!key || !notificationCategories.includes(key))
          throw new IdentityError(404);
        if (method === "PUT") {
          if (
            typeof body.enabled !== "boolean" ||
            typeof body.cadence !== "string" ||
            !cadenceOptions.includes(body.cadence)
          )
            throw new IdentityError(400);
          return (
            await sql`insert into km.notification_preferences(tenant_id,member_id,category,enabled,cadence)
            values(${tenant},${member.id},${key},${body.enabled},${body.cadence})
            on conflict(tenant_id,member_id,category) do update set enabled=excluded.enabled,cadence=excluded.cadence
            returning category,enabled,cadence`.execute(tx)
          ).rows[0];
        }
        if (method === "DELETE") {
          await sql`delete from km.notification_preferences where member_id=${member.id} and category=${key}`.execute(
            tx,
          );
          return { category: key };
        }
      }
      if (resource === "notifications") {
        const store = new EditorStore(tx, tenant, actor);
        const visible = async (resource: string | null) =>
          resource === null || (await store.can("content.read", resource));
        if (method === "GET" && (!key || key === "digest")) {
          const digestOnly = key === "digest";
          const rows = (
            await sql<{
              id: string;
              category: string;
              about: string | null;
              resource_id: string | null;
              critical: boolean;
              created_at: Date;
              read_at: Date | null;
              available_at: Date;
              cadence: string;
            }>`select id,category,substring(event_key from '^((?:gap|file|backup)-[a-z]+):') about,resource_id,critical,created_at,read_at,available_at,cadence
            from km.channel_notifications where member_id=${member.id}
              and available_at<=clock_timestamp()
              and (not ${digestOnly} or (cadence<>'immediate' and read_at is null))
            order by critical desc,created_at desc,id limit 100`.execute(tx)
          ).rows;
          const permitted = [];
          for (const { resource_id, ...row } of rows) {
            if (await visible(resource_id)) permitted.push(row);
          }
          if (!digestOnly) return permitted;
          const groups = new Map<
            string,
            {
              category: string;
              cadence: string;
              available_at: Date;
              count: number;
            }
          >();
          for (const { category, cadence, available_at } of permitted) {
            const fingerprint = JSON.stringify([
              category,
              cadence,
              available_at,
            ]);
            const previous = groups.get(fingerprint);
            if (previous) previous.count++;
            else
              groups.set(fingerprint, {
                category,
                cadence,
                available_at,
                count: 1,
              });
          }
          return [...groups.values()];
        }
        if (method === "PATCH" && key) {
          const notification = id(key);
          const current = (
            await sql<{
              resource_id: string | null;
            }>`select resource_id from km.channel_notifications
            where member_id=${member.id} and id=${notification} and available_at<=clock_timestamp()`.execute(
              tx,
            )
          ).rows[0];
          if (!current || !(await visible(current.resource_id)))
            throw new IdentityError(404);
          return (
            await sql`update km.channel_notifications set read_at=coalesce(read_at,now())
            where member_id=${member.id} and id=${notification} returning id,read_at`.execute(
              tx,
            )
          ).rows[0];
        }
      }
      throw new IdentityError(404);
    });
  }
}
