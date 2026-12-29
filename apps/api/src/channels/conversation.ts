import { aiPaused } from "../knowledge/rollout.js";
import { readObject } from "../wiki/objects.js";
import { Wiki } from "../wiki/wiki.js";
import { assess } from "../identity/policy.js";
import { Lifecycle } from "../editor/lifecycle.js";
import { createHash, randomUUID } from "node:crypto";
import { sql, type TenantTransaction } from "@km/foundation";
import { Chat } from "../conversation/chat.js";
import { EditorStore } from "../editor/store.js";
import { IdentityError, digest, id, string } from "../identity/security.js";
import { audit, type Actor, type Sessions } from "../identity/sessions.js";
import type { ChannelEvent, Provider } from "./channels.js";
import type { ChannelRuntime, Principal } from "./delivery.js";

type Bound = Extract<Actor, { kind: "member" }>["member"] & {
  tenant_id: string;
  provider: Provider;
  distribution: "public" | "link" | "blocked";
  installation_id: string;
  provider_subject: string;
};

async function identity(tx: TenantTransaction, principal: Principal) {
  return (
    await sql<Bound>`select m.*,i.provider,i.distribution,l.installation_id,l.provider_subject,l.id session_id,false stepped_up,
     (o.require_mfa or km.member_requires_mfa(m.tenant_id,m.id)) require_mfa,o.require_sso
     from km.channel_links l join km.channel_installations i
       on (i.tenant_id,i.id)=(l.tenant_id,l.installation_id)
     join km.memberships m on (m.tenant_id,m.id)=(l.tenant_id,l.member_id)
     join km.organizations o on o.tenant_id=l.tenant_id
     where l.id=${principal.link_id} and m.id=${principal.member_id}
       and l.provider_subject is not null and l.revoked_at is null
       and l.expires_at>clock_timestamp() and i.active and m.state='active' and o.state='active' and o.billing_stage<>'read_only'
       and (m.guest_until is null or m.guest_until>clock_timestamp())
       and (not (m.admin or o.require_mfa or km.member_requires_mfa(m.tenant_id,m.id)) or m.totp_secret is not null)`.execute(
      tx,
    )
  ).rows[0];
}

const usePrivate =
  "Para continuar, envie sua mensagem diretamente ao Knowledge Manager.";

const paused =
  "As respostas com IA estão pausadas nesta empresa. Fale com quem administra a empresa.";

export class ChannelConversations implements ChannelRuntime {
  private readonly chat: Chat;

  constructor(
    sessions: Sessions,
    readonly send: ChannelRuntime["send"],
    private readonly fetchAttachment: (
      tenant: string,
      installation: string,
      reference: string,
    ) => Promise<{ filename: string; contentType: string; bytes: Buffer }>,
    private readonly readAudience: (
      tenant: string,
      installation: string,
      thread: string,
    ) => Promise<readonly string[] | null>,
  ) {
    this.chat = new Chat(sessions);
  }

  private async publishedMedia(
    tx: TenantTransaction,
    member: Bound,
    page: string,
    attachment: string,
    publication?: string,
  ) {
    if (
      member.distribution !== "public" ||
      !(await assess(
        tx,
        member.tenant_id,
        { kind: "member", member },
        {
          action: "content.read",
          resource: page,
          channel: member.provider,
          purpose: "default",
          external: true,
          allowedExternalClassifications: ["public"],
        },
      ))
    )
      return null;
    return (
      (
        await sql<{
          publication_id: string;
          id: string;
          filename: string;
          content_type: string;
          bytes: Buffer | null;
          digest: string;
        }>`select f.publication_id,f.id,f.filename,f.content_type,f.bytes,f.digest
        from km.ingest_clean_files f join km.ingest_eligible g
        on (g.tenant_id,g.page_id,g.publication_id)=(f.tenant_id,f.page_id,f.publication_id)
        join km.wiki_attachments w on (w.tenant_id,w.page_id,w.id)=(f.tenant_id,f.page_id,f.id)
        where f.page_id=${page} and f.id=${attachment}
          and (${publication ?? null}::uuid is null or f.publication_id=${publication ?? null})
          and f.content_type in ('application/pdf','image/png','image/jpeg','image/webp')
          and coalesce(w.object_size,octet_length(f.bytes))<=1048576`.execute(
          tx,
        )
      ).rows[0] ?? null
    );
  }

  private async audience(tx: TenantTransaction, member: Bound, thread: string) {
    const raw = await this.readAudience(
      member.tenant_id,
      member.installation_id,
      thread,
    );
    if (!raw || raw.length < 2 || raw.length > 20) return null;
    const subjects = [...new Set(raw)].sort();
    if (
      subjects.length !== raw.length ||
      !subjects.includes(member.provider_subject)
    )
      return null;
    const links = (
      await sql<Principal>`select id link_id,member_id from km.channel_links
      where installation_id=${member.installation_id} and provider_subject=any(${subjects}::text[])
        and revoked_at is null and expires_at>clock_timestamp()`.execute(tx)
    ).rows;
    if (links.length !== subjects.length) return null;
    for (const link of links) if (!(await identity(tx, link))) return null;
    const allows = async (page: string) => {
      for (const link of links) {
        const recipient = await identity(tx, link);
        if (!recipient) return false;
        for (const action of ["content.read", "knowledge.query"] as const) {
          if (
            !(await assess(
              tx,
              member.tenant_id,
              { kind: "member", member: recipient },
              {
                action,
                resource: page,
                channel: member.provider,
                purpose: "default",
                external: true,
                allowedExternalClassifications: ["public"],
              },
            ))
          )
            return false;
        }
      }
      return true;
    };
    return { subjects, allows };
  }

  async process(
    tx: TenantTransaction,
    principal: Principal,
    event: ChannelEvent,
    installation: string,
  ) {
    if (
      (event.type !== "message" && event.type !== "action") ||
      event.direct === undefined ||
      event.attachmentRefs.length > 3
    )
      return null;
    const member = await identity(tx, principal);
    if (!member || member.distribution === "blocked") return null;
    const originalThread = event.threadId;
    const collective = event.direct === false;
    if (
      collective &&
      (member.distribution !== "public" ||
        event.type !== "message" ||
        event.attachmentRefs.length)
    )
      return { reference: "km-use-private" };
    const audience = collective
      ? await this.audience(tx, member, originalThread)
      : null;
    if (collective && !audience) return { reference: "km-use-private" };
    // Separate collective and private bindings even if a provider reuses identifiers.
    event = {
      ...event,
      threadId: (collective ? "group:" : "direct:") + originalThread,
    };
    const file = /^\/arquivo ([a-f0-9-]{36}) ([a-f0-9-]{36})$/i.exec(
      event.text,
    );
    if (event.type === "message" && file) {
      if (collective || event.attachmentRefs.length)
        return { reference: "km-use-private" };
      const page = id(file[1]);
      const record = await this.publishedMedia(tx, member, page, id(file[2]));
      if (!record) return null;
      return {
        reference: `km-media:${page}:${record.id}:${record.publication_id}`,
      };
    }
    const store = new EditorStore(tx, member.tenant_id, {
      kind: "member",
      member,
    });
    const fresh = async () => !!(await identity(tx, principal));
    // Avoid orphan conversations if two distinct messages for a new thread arrive at once.
    await sql`select pg_advisory_xact_lock(hashtext(${member.tenant_id}),
      hashtext(${JSON.stringify([installation, principal.link_id, event.threadId])}))`.execute(
      tx,
    );
    if (event.type === "action") {
      if (event.attachmentRefs.length) return null;
      if (
        event.text === "feedback:helpful" ||
        event.text === "feedback:unhelpful"
      ) {
        const bound = (
          await sql<{ id: string }>`select t.id from km.channel_threads b
            join km.conversation_turns t on (t.tenant_id,t.conversation_id)=(b.tenant_id,b.conversation_id)
            where b.installation_id=${installation} and b.link_id=${principal.link_id}
              and b.thread_id=${event.threadId} and t.channel_link_id=${principal.link_id}
              and t.origin=${member.provider} and t.state='completed'
            order by t.created_at desc,t.id desc limit 1`.execute(tx)
        ).rows[0];
        if (bound && (await fresh()))
          await this.chat.channelFeedback(
            store,
            bound.id,
            event.text === "feedback:helpful" ? "helpful" : "unhelpful",
            fresh,
          );
        return null;
      }
      const contribution = /^contribute:([A-Za-z0-9_-]{43})$/.exec(
        event.text,
      )?.[1];
      if (contribution) {
        const proof = (
          await sql<{ attachment_id: string; space_id: string; title: string }>`
          delete from km.channel_contribution_proofs where link_id=${principal.link_id}
            and proof_digest=${digest(contribution)} and expires_at>clock_timestamp()
          returning attachment_id,space_id,title`.execute(tx)
        ).rows[0];
        if (
          !proof ||
          !(await assess(tx, store.tenant, store.actor, {
            action: "content.edit",
            resource: proof.space_id,
            channel: member.provider,
            purpose: "default",
            external: false,
          }))
        )
          return null;
        const attachment = (
          await sql<{ text_content: string }>`
          select a.text_content from km.conversation_attachments a
          join km.conversations c on (a.tenant_id,a.conversation_id)=(c.tenant_id,c.id)
          where a.id=${proof.attachment_id} and a.expires_at>clock_timestamp()
            and c.owner_id=${member.id} and c.deleted_at is null`.execute(tx)
        ).rows[0];
        if (!attachment || !(await fresh())) return null;
        await new Wiki(tx, store.tenant, store.actor).dispatch(
          "POST",
          "/v1/wiki/pages",
          {
            spaceId: proof.space_id,
            title: proof.title,
            classification: "restricted",
            content: attachment.text_content,
          },
          new URLSearchParams(),
        );
        await audit(
          tx,
          store.tenant,
          member.id,
          "channel.contribution.confirm",
          "success",
          proof.attachment_id,
        );
        return null;
      }
      const approval = /^review:([A-Za-z0-9_-]{43})$/.exec(event.text)?.[1];
      if (approval) {
        if (!(await fresh())) return null;
        const proof = (
          await sql<{
            review_page_id: string;
            review_id: string;
            approved: boolean;
          }>`
          delete from km.channel_confirmations p where p.link_id=${principal.link_id}
            and p.proof_digest=${digest(approval)} and p.review_id is not null
            and p.expires_at>clock_timestamp() returning p.review_page_id,p.review_id,p.approved`.execute(
            tx,
          )
        ).rows[0];
        if (!proof) return null;
        const reviewStore = new EditorStore(
          tx,
          member.tenant_id,
          store.actor,
          member.provider,
        );
        if (
          !(await reviewStore.can("content.approve", proof.review_page_id)) ||
          !(await fresh())
        )
          return null;
        await new Lifecycle(reviewStore).dispatch(
          "POST",
          `/v1/editor/pages/${proof.review_page_id}/reviews/${proof.review_id}/decision`,
          { approved: proof.approved },
        );
        await audit(
          tx,
          store.tenant,
          member.id,
          "channel.review.confirm",
          "success",
          proof.review_id,
        );
        return null;
      }
      const nonce = /^resume:([A-Za-z0-9_-]{43})$/.exec(event.text)?.[1];
      if (!nonce || !(await fresh())) return null;
      const confirmation = (
        await sql<{ conversation_id: string }>`
        delete from km.channel_confirmations p using km.conversations c
        where (c.tenant_id,c.id)=(p.tenant_id,p.conversation_id)
          and c.owner_id=${member.id} and c.deleted_at is null
          and p.link_id=${principal.link_id} and p.proof_digest=${digest(nonce)}
          and p.expires_at>clock_timestamp() returning p.conversation_id`.execute(
          tx,
        )
      ).rows[0];
      if (!confirmation) return null;
      await sql`insert into km.channel_threads (tenant_id,installation_id,link_id,thread_id,conversation_id)
        values(${store.tenant},${installation},${principal.link_id},${event.threadId},${confirmation.conversation_id})
        on conflict(tenant_id,installation_id,link_id,thread_id) do update
        set conversation_id=excluded.conversation_id`.execute(tx);
      await audit(
        tx,
        store.tenant,
        member.id,
        "channel.continuity.confirm",
        "success",
        confirmation.conversation_id,
      );
      return null;
    }
    if (await aiPaused(store)) return { reference: "km-ai-paused" };
    const payload = {
      message: string(
        event.text ||
          (event.attachmentRefs.length ? "Consulte o documento anexado." : ""),
        1000,
      ),
      scope: null,
      mode: "hybrid",
      modelRevision: null,
      branchFrom: null,
      attachmentIds: [] as string[],
    };
    const binding = (
      await sql<{ conversation_id: string }>`select conversation_id
      from km.channel_threads where installation_id=${installation}
        and link_id=${principal.link_id} and thread_id=${event.threadId}`.execute(
        tx,
      )
    ).rows[0];
    const conversation = binding?.conversation_id ?? randomUUID();
    if (!binding) {
      await sql`insert into km.conversations (tenant_id,id,owner_id,title)
        values(${store.tenant},${conversation},${member.id},'Conversa de canal')`.execute(
        tx,
      );
      await sql`insert into km.channel_threads (tenant_id,installation_id,link_id,thread_id,conversation_id)
        values(${store.tenant},${installation},${principal.link_id},${event.threadId},${conversation})`.execute(
        tx,
      );
    }
    if (binding) {
      const owner =
        await sql`select 1 from km.conversations where id=${conversation}
        and owner_id=${member.id} and deleted_at is null`.execute(tx);
      if (!owner.rows.length) return null;
    }
    for (const ref of event.attachmentRefs) {
      if (!(await fresh())) return null;
      const { filename, contentType, bytes } = await this.fetchAttachment(
        store.tenant,
        installation,
        string(ref, 2048),
      );
      if (
        bytes.length >
        (["audio/wav", "audio/ogg"].includes(contentType) ? 1048576 : 48000)
      )
        throw new IdentityError(400);
      if (!(await fresh())) return null;
      const attachment = await this.chat.attachChannelDocument(
        store,
        conversation,
        {
          filename,
          contentType,
          data: bytes.toString("base64"),
        },
      );
      payload.attachmentIds.push(attachment.id);
    }
    const parent =
      (
        await sql<{ id: string }>`select t.id from km.conversation_turns t
      join km.conversations c on (c.tenant_id,c.id)=(t.tenant_id,t.conversation_id)
      where c.id=${conversation} and c.owner_id=${member.id} and c.deleted_at is null
        and t.origin=${member.provider} and t.state='completed'
      order by t.created_at desc,t.id desc limit 1`.execute(tx)
      ).rows[0]?.id ?? null;
    const turn = randomUUID();
    const answer = await this.chat.answerChannel(
      store,
      payload.message,
      member.provider,
      fresh,
      conversation,
      payload.attachmentIds,
      audience?.allows,
      collective ? null : parent,
    );
    if (!answer || !(await fresh())) return null;
    await sql`insert into km.conversation_turns
      (tenant_id,id,conversation_id,parent_id,request_id,request_hash,payload,state,result,origin,channel_link_id)
      select c.tenant_id,${turn},c.id,${parent},${turn},${digest(event.providerEventId)},
      ${JSON.stringify(payload)}::jsonb,'completed',${JSON.stringify(answer)}::jsonb,${member.provider},${principal.link_id}
      from km.conversations c where c.id=${conversation} and c.owner_id=${member.id} and c.deleted_at is null`.execute(
      tx,
    );
    return {
      reference: audience
        ? JSON.stringify({
            turn,
            thread: originalThread,
            subjects: audience.subjects,
          })
        : turn,
    };
  }

  async renderAuthorized(
    tx: TenantTransaction,
    principal: Principal,
    reference: string,
    destination: string,
  ) {
    const member = await identity(tx, principal);
    if (!member || member.distribution === "blocked") return null;
    const target =
      (
        await sql`select 1 from km.channel_links where id=${principal.link_id}
      and member_id=${member.id} and provider_subject=${destination}`.execute(
          tx,
        )
      ).rows.length > 0;
    if (!target) return null;
    const file =
      /^km-media:([a-f0-9-]{36}):([a-f0-9-]{36}):([a-f0-9-]{36})$/.exec(
        reference,
      );
    if (file) {
      const page = id(file[1]);
      const record = await this.publishedMedia(
        tx,
        member,
        page,
        id(file[2]),
        id(file[3]),
      );
      if (!record || !(await identity(tx, principal))) return null;
      const bytes =
        record.bytes ?? (await readObject(member.tenant_id, record.id));
      if (
        bytes.length > 1048576 ||
        createHash("sha256").update(bytes).digest("hex") !== record.digest
      )
        return null;
      const fresh = await identity(tx, principal);
      if (
        !fresh ||
        !(await this.publishedMedia(
          tx,
          fresh,
          page,
          record.id,
          record.publication_id,
        ))
      )
        return null;
      return {
        text: "",
        media: {
          filename: record.filename,
          contentType: record.content_type,
          bytes,
        },
      };
    }
    if (reference === "km-use-private") return usePrivate;
    if (reference === "km-ai-paused") return paused;
    if (reference.startsWith("{")) {
      if (member.distribution !== "public") return usePrivate;
      const expected = JSON.parse(reference) as {
        turn: string;
        thread: string;
        subjects: string[];
      };
      const audience = await this.audience(tx, member, expected.thread);
      if (
        !audience ||
        JSON.stringify(audience.subjects) !== JSON.stringify(expected.subjects)
      )
        return usePrivate;
      const text = await this.chat.renderChannel(
        new EditorStore(tx, member.tenant_id, { kind: "member", member }),
        id(expected.turn),
        member.provider,
        async () => !!(await identity(tx, principal)),
        audience.allows,
      );
      return text === null
        ? usePrivate
        : {
            text,
            group: { thread: expected.thread, subjects: audience.subjects },
          };
    }
    const notification = /^km-notification:([a-f0-9-]{36})$/.exec(
      reference,
    )?.[1];
    if (notification) {
      const current = (
        await sql<{
          resource_id: string | null;
        }>`select n.resource_id from km.channel_notifications n
        join km.notification_preferences p using (tenant_id,member_id,category)
        join km.channel_notification_targets t using (tenant_id,member_id,category)
        where n.id=${id(notification)} and n.member_id=${member.id} and t.link_id=${principal.link_id}
          and n.read_at is null and (n.critical or p.enabled)`.execute(tx)
      ).rows[0];
      if (!current) return null;
      const store = new EditorStore(
        tx,
        member.tenant_id,
        { kind: "member", member },
        member.provider,
      );
      if (
        current.resource_id &&
        !(await assess(tx, member.tenant_id, store.actor, {
          action: "content.read",
          resource: current.resource_id,
          channel: member.provider,
          purpose: "default",
          external: true,
          allowedExternalClassifications: ["public"],
        }))
      )
        return null;
      if (!(await identity(tx, principal))) return null;
      return "Há uma notificação na central do Knowledge Manager.";
    }
    const text =
      member.distribution === "public"
        ? await this.chat.renderChannel(
            new EditorStore(tx, member.tenant_id, { kind: "member", member }),
            id(reference),
            member.provider,
            async () => !!(await identity(tx, principal)),
          )
        : null;
    if (text !== null) return text;
    const origin = process.env.KM_CHANNEL_PUBLIC_ORIGIN;
    if (!origin) return null;
    const base = new URL(origin);
    if (
      base.protocol !== "https:" ||
      base.username ||
      base.password ||
      base.href !== base.origin + "/"
    )
      return null;
    const available = await sql`select 1 from km.conversation_turns t
      join km.conversations c on (c.tenant_id,c.id)=(t.tenant_id,t.conversation_id)
      where t.id=${reference} and t.origin=${member.provider} and c.owner_id=${member.id}
      and t.channel_link_id=${principal.link_id}
      and c.deleted_at is null and t.created_at>clock_timestamp()-interval '1 hour'`.execute(
      tx,
    );
    if (!available.rows.length || !(await identity(tx, principal))) return null;
    base.searchParams.set("chat", "");
    base.searchParams.set("turno", reference);
    base.searchParams.set("organizacao", member.tenant_id);
    return "Abra a conversa no Knowledge Manager: " + base.href;
  }
}
