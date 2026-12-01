import { createHmac, timingSafeEqual } from "node:crypto";
import { IdentityError, input, string } from "../identity/security.js";
import type { ChannelAdapter, ChannelEvent } from "./channels.js";
import {
  graphRequest,
  metaId,
  verifyWhatsAppAccount,
  whatsappCredential,
} from "./whatsapp-config.js";

const secureMatch = (left: Buffer, right: Buffer) =>
  left.length === right.length && timingSafeEqual(left, right);

export class WhatsApp implements ChannelAdapter {
  constructor(private readonly fetcher: typeof fetch = fetch) {}

  validateCredential(value: string) {
    whatsappCredential(value);
  }

  test(value: string) {
    return verifyWhatsAppAccount(this.fetcher, whatsappCredential(value));
  }

  challenge(query: URLSearchParams, value: string) {
    const credential = whatsappCredential(value);
    const challenge = query.get("hub.challenge");
    const token = query.get("hub.verify_token");
    if (
      query.get("hub.mode") !== "subscribe" ||
      !challenge ||
      !/^\d{1,64}$/.test(challenge) ||
      !token ||
      !secureMatch(Buffer.from(token), Buffer.from(credential.verifyToken))
    )
      throw new IdentityError(403);
    return challenge;
  }

  async verify(
    raw: Buffer,
    headers: Readonly<Record<string, string>>,
    value: string,
  ): Promise<ChannelEvent[]> {
    const credential = whatsappCredential(value);
    const signature = headers["x-hub-signature-256"];
    if (!signature || !/^sha256=[a-f0-9]{64}$/.test(signature))
      throw new IdentityError(403);
    const expected = createHmac("sha256", credential.appSecret)
      .update(raw)
      .digest();
    if (!secureMatch(Buffer.from(signature.slice(7), "hex"), expected))
      throw new IdentityError(403);
    let decoded: unknown;
    try {
      decoded = JSON.parse(raw.toString("utf8"));
    } catch {
      throw new IdentityError(400);
    }
    const root = input(decoded);
    if (root.object !== "whatsapp_business_account" || !Array.isArray(root.entry))
      throw new IdentityError(400);
    const events: ChannelEvent[] = [];
    let installationMatched = false;
    for (const item of root.entry) {
      const entry = input(item);
      if (entry.id !== credential.accountId || !Array.isArray(entry.changes))
        continue;
      for (const candidate of entry.changes) {
        const change = input(candidate);
        if (change.field !== "messages") continue;
        const body = input(change.value);
        if (input(body.metadata).phone_number_id !== credential.phoneId) continue;
        installationMatched = true;
        for (const item of Array.isArray(body.messages) ? body.messages : []) {
          const event = normalizedMessage(input(item));
          if (event) events.push(event);
        }
      }
    }
    if (!installationMatched) throw new IdentityError(403);
    return events;
  }

  send(value: string, destination: string, delivery: string, text: string) {
    return this.dispatch(value, destination, delivery, {
      type: "text",
      text: { body: string(text, 4096), preview_url: false },
    });
  }

  private async dispatch(
    value: string,
    destination: string,
    delivery: string,
    content: Record<string, unknown>,
    signal?: AbortSignal,
  ) {
    const credential = whatsappCredential(value);
    try {
      const response = await graphRequest(
        this.fetcher,
        credential,
        credential.phoneId + "/messages",
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: metaId(destination),
            biz_opaque_callback_data: delivery,
            ...content,
          }),
          ...(signal ? { signal } : {}),
        },
      );
      if (response.status === 429) return "retry" as const;
      if (response.status >= 500) return "uncertain" as const;
      if (!response.ok) return "denied" as const;
      const result = (await response.json()) as { messages?: { id?: string }[] };
      return typeof result.messages?.[0]?.id === "string"
        ? ("sent" as const)
        : ("uncertain" as const);
    } catch {
      return "uncertain" as const;
    }
  }
}

function normalizedMessage(message: Record<string, unknown>): ChannelEvent | null {
  const senderRef = metaId(message.from);
  const providerEventId = string(message.id, 220);
  const timestamp = string(message.timestamp, 12);
  if (!/^\d{10}$/.test(timestamp)) throw new IdentityError(400);
  const occurredAt = Number(timestamp) * 1000;
  if (occurredAt > Date.now() + 300000) throw new IdentityError(400);
  const common = {
    providerEventId,
    senderRef,
    threadId: senderRef,
    direct: true,
    occurredAt,
  };
  if (message.type === "text") {
    const text = string(input(message.text).body, 4096).trim();
    const proof = /^\/vincular ([A-Za-z0-9_-]{43})$/.exec(text);
    if (proof)
      return { ...common, type: "link", text: proof[1]!, attachmentRefs: [] };
    return { ...common, type: "message", text, attachmentRefs: [] };
  }
  if (message.type === "interactive") {
    const interactive = input(message.interactive);
    if (interactive.type !== "button_reply") return null;
    const text = string(input(interactive.button_reply).id, 200);
    if (!/^(resume|review|contribute):[A-Za-z0-9_-]{43}$/.test(text)) return null;
    return { ...common, type: "action", text, attachmentRefs: [] };
  }
  return null;
}
