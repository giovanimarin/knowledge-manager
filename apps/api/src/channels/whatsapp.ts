import { createHmac, timingSafeEqual } from "node:crypto";
import { IdentityError, input, string } from "../identity/security.js";
import type { ChannelAdapter, ChannelEvent } from "./channels.js";
import {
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

  async send() {
    // The next increment connects Graph dispatch to the C6 outbox.
    return "denied" as const;
  }
}

function normalizedMessage(message: Record<string, unknown>): ChannelEvent | null {
  const senderRef = metaId(message.from);
  const providerEventId = string(message.id, 220);
  const common = { providerEventId, senderRef, threadId: senderRef, direct: true };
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
