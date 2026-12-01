import { createHash, createHmac, randomUUID } from "node:crypto";
import { WhatsApp } from "../apps/api/dist/channels/whatsapp.js";
import assert from "node:assert/strict";
import test from "node:test";
import {
  verifyWhatsAppAccount,
  whatsappCredential,
} from "../apps/api/dist/channels/whatsapp-config.js";

const raw = JSON.stringify({
  apiVersion: "v25.0",
  accountId: "123",
  phoneId: "456",
  accessToken: "disposable",
  appSecret: "disposable-secret",
  verifyToken: "disposable-verification-token",
});

test("Meta configuration validates the phone against its account", async () => {
  const credential = whatsappCredential(raw);
  assert.throws(() => whatsappCredential('{"apiVersion":"../"}'));
  const calls = [];
  await verifyWhatsAppAccount(async (url, options) => {
    calls.push(url);
    assert.equal(options.redirect, "error");
    assert.equal(options.headers.Authorization, "Bearer disposable");
    return Response.json(
      calls.length === 1
        ? {
            data: [{ id: "999" }],
            paging: {
              next: "https://invalid.example",
              cursors: { after: "x" },
            },
          }
        : { data: [{ id: credential.phoneId }] },
    );
  }, credential);
  assert.equal(calls.length, 2);
  assert.ok(
    calls.every((url) => url.startsWith("https://graph.facebook.com/")),
  );
  await assert.rejects(
    verifyWhatsAppAccount(async () => Response.json({ data: [] }), credential),
    { status: 409 },
  );
});

function webhook(value, account = "123") {
  const rawBody = Buffer.from(
    JSON.stringify({
      object: "whatsapp_business_account",
      entry: [
        {
          id: account,
          changes: [
            {
              field: "messages",
              value: { metadata: { phone_number_id: "456" }, ...value },
            },
          ],
        },
      ],
    }),
  );
  const signature = createHmac("sha256", "disposable-secret")
    .update(rawBody)
    .digest("hex");
  return [rawBody, { "x-hub-signature-256": "sha256=" + signature }];
}

test("Meta authenticates the exact webhook bytes and scopes batched events", async () => {
  const adapter = new WhatsApp();
  const query = new URLSearchParams({
    "hub.mode": "subscribe",
    "hub.challenge": "123456",
    "hub.verify_token": "disposable-verification-token",
  });
  assert.equal(adapter.challenge(query, raw), "123456");
  query.set("hub.verify_token", "bad");
  assert.throws(() => adapter.challenge(query, raw), { status: 403 });
  const key = randomUUID();
  const timestamp = String(Math.floor(Date.now() / 1000));
  const data = {
    messages: [
      {
        id: "wamid.1",
        from: "5511999999999",
        type: "text",
        timestamp,
        text: { body: "/vincular " + "a".repeat(43) },
      },
      {
        id: "wamid.2",
        from: "5511999999999",
        type: "document",
        timestamp,
        document: { id: "1234" },
      },
    ],
    statuses: [
      {
        id: "wamid.3",
        recipient_id: "5511999999999",
        status: "read",
        biz_opaque_callback_data: key,
      },
    ],
  };
  const [bytes, headers] = webhook(data);
  const [link, document, receipt] = await adapter.verify(bytes, headers, raw);
  assert.equal(link.type, "link");
  assert.deepEqual(document.attachmentRefs, ["1234"]);
  assert.deepEqual(receipt.receipt, { deliveryId: key, status: "read" });
  await assert.rejects(
    adapter.verify(Buffer.concat([bytes, Buffer.from(" ")]), headers, raw),
    { status: 403 },
  );
  await assert.rejects(adapter.verify(...webhook(data, "987"), raw), {
    status: 403,
  });
});

test("Meta Graph dispatch distinguishes retryable rejection and unknown acceptance", async () => {
  const key = randomUUID();
  const calls = [];
  const adapter = new WhatsApp(async (url, options) => {
    calls.push([url, JSON.parse(options.body)]);
    if (calls.length === 1) return new Response(null, { status: 429 });
    if (calls.length === 2) throw new Error("connection interrupted");
    if (calls.length === 3)
      return Response.json({ error: { code: 190 } }, { status: 400 });
    return Response.json({ messages: [{ id: "wamid.1" }] });
  });
  for (const outcome of ["retry", "uncertain", "credential_rejected", "sent"]) {
    assert.equal(await adapter.send(raw, "5511999999999", key, "Olá"), outcome);
  }
  for (const [url, body] of calls) {
    assert.equal(url, "https://graph.facebook.com/v25.0/456/messages");
    assert.equal(body.biz_opaque_callback_data, key);
    assert.equal(body.recipient_type, "individual");
  }
});

test("Meta media download verifies origin, checksum and size", async () => {
  const bytes = Buffer.from("media fixture");
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  let target = "https://lookaside.fbsbx.com/whatsapp_business/attachments/1";
  const adapter = new WhatsApp(async (url, options) => {
    assert.equal(options.redirect, "error");
    if (String(url).startsWith("https://graph.facebook.com/")) {
      return Response.json({
        id: "1234",
        mime_type: "application/pdf",
        sha256,
        file_size: bytes.length,
        url: target,
      });
    }
    return new Response(bytes);
  });
  const received = await adapter.fetchAttachment(
    raw,
    "1234",
    AbortSignal.timeout(1000),
  );
  assert.deepEqual(received.bytes, bytes);
  target = "https://invalid.example/media";
  await assert.rejects(
    adapter.fetchAttachment(raw, "1234", AbortSignal.timeout(1000)),
    {
      status: 403,
    },
  );
});

test("Meta uploads media before sending its provider ID and stable delivery key", async () => {
  const key = randomUUID();
  const bytes = Buffer.from("pdf fixture");
  const calls = [];
  const adapter = new WhatsApp(async (url, options) => {
    calls.push(url);
    if (url.endsWith("/media")) {
      const file = options.body.get("file");
      assert.deepEqual(Buffer.from(await file.arrayBuffer()), bytes);
      return Response.json({ id: "1234" });
    }
    const envelope = JSON.parse(options.body);
    assert.equal(envelope.document.id, "1234");
    assert.equal(envelope.biz_opaque_callback_data, key);
    return Response.json({ messages: [{ id: "wamid.media" }] });
  });
  const result = await adapter.sendMedia(
    raw,
    "5511999999999",
    key,
    { filename: "sample.pdf", contentType: "application/pdf", bytes },
    AbortSignal.timeout(1000),
  );
  assert.equal(result, "sent");
  assert.deepEqual(calls, [
    "https://graph.facebook.com/v25.0/456/media",
    "https://graph.facebook.com/v25.0/456/messages",
  ]);
});

test("Meta templates use an explicitly configured name and locale", async () => {
  const configured = JSON.stringify({
    ...JSON.parse(raw),
    notificationTemplate: { name: "notice", language: "pt_BR" },
  });
  const adapter = new WhatsApp(async (_url, options) => {
    const envelope = JSON.parse(options.body);
    assert.equal(envelope.type, "template");
    assert.deepEqual(envelope.template, {
      name: "notice",
      language: { code: "pt_BR" },
    });
    assert.equal(envelope.text, undefined);
    return Response.json({ messages: [{ id: "wamid.template" }] });
  });
  const destination = "5511999999999";
  const key = randomUUID();
  assert.equal(await adapter.sendTemplate(raw, destination, key), "denied");
  const result = await adapter.sendTemplate(configured, destination, key);
  assert.equal(result, "sent");
});
