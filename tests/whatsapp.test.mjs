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
            paging: { next: "https://invalid.example", cursors: { after: "x" } },
          }
        : { data: [{ id: credential.phoneId }] },
    );
  }, credential);
  assert.equal(calls.length, 2);
  assert.ok(calls.every((url) => url.startsWith("https://graph.facebook.com/")));
  await assert.rejects(
    verifyWhatsAppAccount(async () => Response.json({ data: [] }), credential),
    { status: 409 },
  );
});
