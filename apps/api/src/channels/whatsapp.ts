import { whatsappFetch } from "./whatsapp-network.js";
import { createHash, createHmac, timingSafeEqual } from "node:crypto";
import { uuid } from "@km/foundation";
import { IdentityError, input, string } from "../identity/security.js";
import type { ChannelAdapter, ChannelEvent } from "./channels.js";
import { ChannelCredentialRejected, type ChannelMedia } from "./delivery.js";
import {
  graphRequest,
  metaId,
  verifyWhatsAppAccount,
  whatsappCredential,
} from "./whatsapp-config.js";

const secureMatch = (left: Buffer, right: Buffer) =>
  left.length === right.length && timingSafeEqual(left, right);

async function credentialRejected(response: Response) {
  if (response.status === 401) return true;
  if (response.status !== 400) return false;
  const body = (await response.json().catch(() => null)) as {
    error?: { code?: number };
  } | null;
  return body?.error?.code === 190;
}

export class WhatsApp implements ChannelAdapter {
  constructor(private readonly fetcher: typeof fetch = whatsappFetch) {}

  validateCredential(value: string) {
    whatsappCredential(value);
  }

  async test(value: string) {
    const credential = whatsappCredential(value);
    await verifyWhatsAppAccount(this.fetcher, credential);
    const template = credential.notificationTemplate;
    if (!template) return;
    const query = new URLSearchParams({
      name: template.name,
      fields: "name,language,status",
    });
    const response = await graphRequest(
      this.fetcher,
      credential,
      credential.accountId + "/message_templates?" + query,
    ).catch(() => {
      throw new IdentityError(502);
    });
    if (!response.ok) throw new IdentityError(409);
    const result = input(await response.json());
    if (
      !Array.isArray(result.data) ||
      !result.data.some((entry) => {
        const item = input(entry);
        return (
          item.name === template.name &&
          item.language === template.language &&
          item.status === "APPROVED"
        );
      })
    )
      throw new IdentityError(409);
  }

  sendTemplate(value: string, destination: string, delivery: string) {
    const { notificationTemplate: template } = whatsappCredential(value);
    if (!template) return Promise.resolve("denied" as const);
    return this.dispatch(value, destination, delivery, {
      type: "template",
      template: { name: template.name, language: { code: template.language } },
    });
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
    if (
      root.object !== "whatsapp_business_account" ||
      !Array.isArray(root.entry)
    )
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
        if (input(body.metadata).phone_number_id !== credential.phoneId)
          continue;
        installationMatched = true;
        for (const item of Array.isArray(body.messages) ? body.messages : []) {
          const event = normalizedMessage(input(item));
          if (event) events.push(event);
        }
        for (const item of Array.isArray(body.statuses) ? body.statuses : []) {
          const receipt = normalizedReceipt(input(item));
          if (receipt) events.push(receipt);
        }
      }
    }
    if (!installationMatched) throw new IdentityError(403);
    return events;
  }

  send(value: string, destination: string, delivery: string, text: string) {
    if (!text.trim() || text.length > 4096)
      return Promise.resolve("denied" as const);
    return this.dispatch(value, destination, delivery, {
      type: "text",
      text: { body: text, preview_url: false },
    });
  }

  async fetchAttachment(value: string, reference: string, signal: AbortSignal) {
    const credential = whatsappCredential(value);
    const identifier = metaId(reference);
    const query = new URLSearchParams({ phone_number_id: credential.phoneId });
    const response = await graphRequest(
      this.fetcher,
      credential,
      identifier + "?" + query,
      { signal },
    );
    if (await credentialRejected(response))
      throw new ChannelCredentialRejected();
    if (!response.ok) throw new IdentityError(502);
    const meta = input(await response.json());
    const providerType = string(meta.mime_type, 80);
    const contentType = /^audio\/ogg;\s*codecs=opus$/i.test(providerType)
      ? "audio/ogg"
      : providerType;
    const extension = mediaExtension(contentType);
    const size = Number(meta.file_size);
    if (
      meta.id !== identifier ||
      !extension ||
      !Number.isInteger(size) ||
      size < 1 ||
      size > 1048576 ||
      typeof meta.sha256 !== "string"
    )
      throw new IdentityError(400);
    const url = new URL(string(meta.url, 2048));
    if (
      url.origin !== "https://lookaside.fbsbx.com" ||
      url.username ||
      url.password ||
      !url.pathname.startsWith("/whatsapp_business/attachments/")
    )
      throw new IdentityError(403);
    const file = await this.fetcher(url, {
      headers: { Authorization: "Bearer " + credential.accessToken },
      redirect: "error",
      signal,
    });
    if (await credentialRejected(file)) throw new ChannelCredentialRejected();
    if (!file.ok || !file.body) throw new IdentityError(502);
    const reader = file.body.getReader();
    const parts: Buffer[] = [];
    let total = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        total += chunk.value.length;
        if (total > size) throw new IdentityError(400);
        parts.push(Buffer.from(chunk.value));
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    const bytes = Buffer.concat(parts);
    const checksum = createHash("sha256").update(bytes).digest();
    const expected = /^[a-f0-9]{64}$/i.test(meta.sha256)
      ? Buffer.from(meta.sha256, "hex")
      : Buffer.from(meta.sha256, "base64");
    if (total !== size || !secureMatch(checksum, expected))
      throw new IdentityError(400);
    return { filename: identifier + "." + extension, contentType, bytes };
  }

  async sendMedia(
    value: string,
    destination: string,
    delivery: string,
    media: ChannelMedia,
    signal: AbortSignal,
  ) {
    const credential = whatsappCredential(value);
    if (
      !mediaExtension(media.contentType) ||
      media.bytes.length < 1 ||
      media.bytes.length > 1048576
    )
      return "denied" as const;
    const type = media.contentType.startsWith("image/")
      ? "image"
      : media.contentType === "audio/ogg"
        ? "audio"
        : "document";
    if (media.contentType === "audio/wav") return "denied" as const;
    const body = new FormData();
    body.set("messaging_product", "whatsapp");
    body.set("type", media.contentType);
    body.set(
      "file",
      new Blob([new Uint8Array(media.bytes)], { type: media.contentType }),
      media.filename,
    );
    let identifier: string;
    try {
      const response = await graphRequest(
        this.fetcher,
        credential,
        credential.phoneId + "/media",
        { method: "POST", body, signal },
      );
      if (response.status === 429 || response.status >= 500)
        return "retry" as const;
      if (!response.ok)
        return (await credentialRejected(response))
          ? ("credential_rejected" as const)
          : ("denied" as const);
      identifier = metaId(input(await response.json()).id);
    } catch {
      // A failed upload has not submitted a message to the destination.
      return "retry" as const;
    }
    return this.dispatch(
      value,
      destination,
      delivery,
      {
        type,
        [type]: {
          id: identifier,
          ...(type === "document" ? { filename: media.filename } : {}),
        },
      },
      signal,
    );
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
      if (!response.ok)
        return (await credentialRejected(response))
          ? ("credential_rejected" as const)
          : ("denied" as const);
      const result = (await response.json()) as {
        messages?: { id?: string }[];
      };
      return typeof result.messages?.[0]?.id === "string"
        ? ("sent" as const)
        : ("uncertain" as const);
    } catch {
      return "uncertain" as const;
    }
  }
}

function normalizedMessage(
  message: Record<string, unknown>,
): ChannelEvent | null {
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
    if (text === "/util" || text === "/nao-util") {
      const feedback = text === "/util" ? "helpful" : "unhelpful";
      return {
        ...common,
        type: "action",
        text: "feedback:" + feedback,
        attachmentRefs: [],
      };
    }
    const type = /^(resume|review|contribute):[A-Za-z0-9_-]{43}$/.test(text)
      ? "action"
      : "message";
    return { ...common, type, text: text.slice(0, 1000), attachmentRefs: [] };
  }
  if (
    message.type === "image" ||
    message.type === "document" ||
    message.type === "audio"
  ) {
    const media = input(message[message.type]);
    const reference = metaId(media.id);
    const text =
      typeof media.caption === "string" ? media.caption.slice(0, 1000) : "";
    return { ...common, type: "message", text, attachmentRefs: [reference] };
  }
  if (message.type === "interactive") {
    const interactive = input(message.interactive);
    if (interactive.type !== "button_reply") return null;
    const text = string(input(interactive.button_reply).id, 200);
    if (!/^(resume|review|contribute):[A-Za-z0-9_-]{43}$/.test(text))
      return null;
    return { ...common, type: "action", text, attachmentRefs: [] };
  }
  return null;
}

function mediaExtension(contentType: string) {
  return new Map([
    ["application/pdf", "pdf"],
    ["image/png", "png"],
    ["image/jpeg", "jpg"],
    ["image/webp", "webp"],
    ["audio/wav", "wav"],
    ["audio/ogg", "ogg"],
  ]).get(contentType);
}

function normalizedReceipt(
  status: Record<string, unknown>,
): ChannelEvent | null {
  const key = status.biz_opaque_callback_data;
  if (typeof key !== "string" || !uuid.test(key)) return null;
  const destination = metaId(status.recipient_id);
  const state = status.status === "sent" ? "accepted" : status.status;
  if (
    state !== "accepted" &&
    state !== "delivered" &&
    state !== "read" &&
    state !== "failed"
  )
    return null;
  const providerId = string(status.id, 180);
  return {
    providerEventId: "status:" + providerId + ":" + state,
    senderRef: destination,
    threadId: destination,
    type: "receipt",
    text: "",
    attachmentRefs: [],
    receipt: { deliveryId: key, status: state },
  };
}
