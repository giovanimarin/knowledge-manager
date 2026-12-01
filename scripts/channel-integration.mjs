import { Teams } from "./api/dist/channels/teams.js";
import { generateKeyPairSync, sign } from "node:crypto";
import { WhatsApp } from "./api/dist/channels/whatsapp.js";
import { createHmac } from "node:crypto";
import { measuredPdf, pdf } from "./api/dist/wiki/conversions.js";
import { setTimeout as pause } from "node:timers/promises";
import { retryDelivery } from "./api/dist/channels/delivery.js";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  Dependencies,
  sql,
} from "./api/node_modules/@km/foundation/dist/index.js";
import { Channels } from "./api/dist/channels/channels.js";
import { digest, seal } from "./api/dist/identity/security.js";
import { Sessions } from "./api/dist/identity/sessions.js";

assert.equal(process.env.KM_EXECUTION_CLASS, "disposable-smoke");
const [, , tenant, member, otherTenant, adminToken, otherAdminToken] =
  process.argv;
const db = new Dependencies();
const installation = randomUUID();
const link = randomUUID();
const subject = "channel-smoke-subject";
let sends = 0;
let retryNext = false;
let failTransport = false;
const deliveryKeys = [];
const sentMedia = [];
const channels = new Channels(new Sessions(db), {
  slack: {
    async verify(raw, headers, credential) {
      assert.equal(credential, "disposable-lab-credential");
      assert.equal(headers["x-test-source"], "signed-fixture");
      return JSON.parse(raw.toString("utf8"));
    },
    async test() {},
    async fetchAttachment(_credential, reference) {
      if (reference === "document.pdf") {
        return {
          filename: reference,
          contentType: "application/pdf",
          bytes: Buffer.from((await pdf("Documento descartável")).bytes),
        };
      }
      assert.equal(reference, "document.txt");
      return {
        filename: reference,
        contentType: "text/plain",
        bytes: Buffer.from("Informação em português"),
      };
    },
    async sendMedia(_credential, destination, key, media) {
      assert.equal(destination, subject);
      assert.ok(key);
      sentMedia.push(media);
      return "sent";
    },
    async send(_credential, destination, key, text) {
      assert.equal(destination, subject);
      assert.ok(text.length > 0);
      deliveryKeys.push(key);
      sends++;
      if (failTransport) return "uncertain";
      const retry = sends === 1 || retryNext;
      retryNext = false;
      return retry ? "retry" : "sent";
    },
  },
});

const scoped = (action) => db.inTenant(tenant, action);
const receive = (key, fields = {}, organization = tenant) =>
  channels.receive(
    organization,
    installation,
    Buffer.from(
      JSON.stringify({
        providerEventId: key,
        senderRef: subject,
        threadId: "fixture-thread",
        type: "message",
        direct: true,
        attachmentRefs: [],
        text: "Qual é a evidência autorizada?",
        ...fields,
      }),
    ),
    { "x-test-source": "signed-fixture" },
  );

async function seed(organization, owner) {
  const credential = await seal(
    "disposable-lab-credential",
    `channel-credential:${organization}:${installation}`,
  );
  await db.inTenant(organization, async (tx) => {
    await sql`insert into km.channel_installations(tenant_id,id,provider,name,credential,link_days,active)
      values(${organization},${installation},'slack','Smoke C6',${credential},30,true)`.execute(
      tx,
    );
    await sql`insert into km.channel_links
      (tenant_id,id,installation_id,member_id,proof_digest,proof_until,provider_subject,expires_at)
      values(${organization},${link},${installation},${owner},'unused',now(),${subject},now()+interval '1 day')`.execute(
      tx,
    );
  });
}

try {
  await seed(tenant, member);

  assert.deepEqual(await receive("first"), {
    accepted: true,
    duplicate: false,
  });
  assert.deepEqual(await receive("first"), { accepted: true, duplicate: true });
  assert.equal(await channels.delivery.processNext(tenant), true);
  assert.equal(await channels.delivery.processNext(tenant), false);
  assert.equal(await channels.delivery.sendNext(tenant), true);
  await scoped(async (tx) => {
    const { rows } =
      await sql`select t.origin,c.owner_id from km.conversation_turns t
      join km.conversations c on (c.tenant_id,c.id)=(t.tenant_id,t.conversation_id)
      where t.channel_link_id=${link}`.execute(tx);
    assert.deepEqual(rows, [{ origin: "slack", owner_id: member }]);
    await sql`update km.channel_outbox set due_at=now() where installation_id=${installation}`.execute(
      tx,
    );
  });
  assert.equal(await channels.delivery.sendNext(tenant), true);
  assert.equal(deliveryKeys.length, 2);
  assert.equal(deliveryKeys[0], deliveryKeys[1]);

  await receive("interrupted");
  assert.equal(await channels.delivery.processNext(tenant), true);
  const interrupted = await scoped(async (tx) => {
    const { rows } =
      await sql`update km.channel_outbox set state='sending',send_fence=${randomUUID()},
        send_until=now()-interval '1 second' where installation_id=${installation}
        and provider_event_id='interrupted' returning id`.execute(tx);
    return rows[0].id;
  });
  assert.equal(await channels.delivery.sendNext(tenant), false);
  await receive("ambiguous-failure", {
    type: "receipt",
    receipt: { deliveryId: interrupted, status: "failed" },
  });
  const retried = await scoped((tx) =>
    retryDelivery(tx, tenant, member, interrupted),
  );
  assert.equal(retried, false);
  assert.equal(await channels.delivery.sendNext(tenant), false);
  assert.equal(sends, 2);

  const confirmation = {
    type: "receipt",
    receipt: { deliveryId: interrupted, status: "read" },
  };
  await receive("late-read", confirmation);
  assert.deepEqual(await receive("late-read", confirmation), {
    accepted: true,
    duplicate: true,
  });
  await receive("late-confirmation", {
    type: "receipt",
    receipt: { deliveryId: interrupted, status: "delivered" },
  });
  const acknowledged = await scoped((tx) =>
    sql`select state,provider_status from km.channel_outbox where id=${interrupted}`.execute(
      tx,
    ),
  );
  const expected = { state: "sent", provider_status: "read" };
  assert.deepEqual(acknowledged.rows, [expected]);

  await receive("queued-retry");
  assert.equal(await channels.delivery.processNext(tenant), true);
  retryNext = true;
  assert.equal(await channels.delivery.sendNext(tenant), true);
  const queued = await scoped(async (tx) => {
    const { rows } = await sql`update km.channel_outbox set due_at=now()
        where installation_id=${installation} and provider_event_id='queued-retry'
          and state='pending' returning id`.execute(tx);
    return rows[0].id;
  });
  await receive("receipt-before-retry", {
    type: "receipt",
    receipt: { deliveryId: queued, status: "delivered" },
  });
  assert.equal(await channels.delivery.sendNext(tenant), false);
  assert.equal(sends, 3);

  await receive("revocation");
  assert.equal(await channels.delivery.processNext(tenant), true);
  await scoped((tx) =>
    sql`update km.channel_links set revoked_at=now() where id=${link}`.execute(
      tx,
    ),
  );
  assert.equal(await channels.delivery.sendNext(tenant), true);
  assert.equal(sends, 3);
  const states = await scoped((tx) =>
    sql`select state from km.channel_outbox where installation_id=${installation} order by state`.execute(
      tx,
    ),
  );
  assert.deepEqual(
    states.rows.map(({ state }) => state),
    ["denied", "sent", "sent", "sent"],
  );
  console.log(
    "C6: dedup, turno C4, retry idempotente e revogação comprovados no banco descartável",
  );
  await remove(tenant);
  await seed(tenant, member);
  const otherMember = await db.inTenant(otherTenant, async (tx) => {
    const { rows } =
      await sql`select id from km.memberships where admin and state='active' limit 1`.execute(
        tx,
      );
    return rows[0].id;
  });
  await seed(otherTenant, otherMember);

  // Five failures in A open the circuit. Each event is acknowledged and
  // processed independently, with the adapter as the only test double.
  failTransport = true;
  for (let attempt = 0; attempt < 5; attempt++) {
    await receive("breaker-" + attempt);
    assert.equal(await channels.delivery.processNext(tenant), true);
    assert.equal(await channels.delivery.sendNext(tenant), true);
  }
  await receive("probe");
  assert.equal(await channels.delivery.processNext(tenant), true);
  let before = sends;
  assert.equal(await channels.delivery.sendNext(tenant), false);
  assert.equal(sends, before);

  // B deliberately uses the same installation UUID and remains healthy.
  failTransport = false;
  await receive("other-tenant", {}, otherTenant);
  assert.equal(await channels.delivery.processNext(otherTenant), true);
  assert.equal(await channels.delivery.sendNext(otherTenant), true);
  assert.equal(sends, before + 1);
  assert.equal(await channels.delivery.sendNext(tenant), false);

  await pause(61_000);
  await receive("after-probe");
  assert.equal(await channels.delivery.processNext(tenant), true);
  failTransport = true;
  before = sends;
  await Promise.all([
    channels.delivery.sendNext(tenant),
    channels.delivery.sendNext(tenant),
  ]);
  assert.equal(sends, before + 1);
  assert.equal(await channels.delivery.sendNext(tenant), false);

  await pause(61_000);
  failTransport = false;
  before = sends;
  assert.equal(await channels.delivery.sendNext(tenant), true);
  await receive("recovered");
  assert.equal(await channels.delivery.processNext(tenant), true);
  assert.equal(await channels.delivery.sendNext(tenant), true);
  assert.equal(sends, before + 2);
  console.log(
    "F09-A2: abertura, pausa, sonda única, recuperação e isolamento aprovados",
  );
  await receive("expired-inbox");
  await receive("expired-outbox");
  assert.equal(await channels.delivery.processNext(tenant), true);
  await scoped(async (tx) => {
    await sql`update km.channel_inbox set received_at=now()-interval '25 hours'
      where provider_event_id in ('expired-inbox','expired-outbox')`.execute(
      tx,
    );
    await sql`update km.channel_outbox set expires_at=now()-interval '1 hour'
      where provider_event_id in ('expired-inbox','expired-outbox')`.execute(
      tx,
    );
  });
  await receive("retention-other", {}, otherTenant);
  await channels.delivery.sweep(tenant);
  await channels.delivery.sweep(tenant);
  const expired = await scoped((tx) =>
    sql`select state,payload from km.channel_outbox
      where provider_event_id in ('expired-inbox','expired-outbox')`.execute(
      tx,
    ),
  );
  assert.deepEqual(expired.rows, [{ state: "denied", payload: "" }]);
  assert.equal((await receive("expired-outbox")).duplicate, true);
  assert.equal(await channels.delivery.processNext(otherTenant), true);
  assert.equal(await channels.delivery.sendNext(otherTenant), true);
  await receive("stale-without-sweep");
  await scoped((tx) =>
    sql`update km.channel_inbox set received_at=now()-interval '25 hours'
      where provider_event_id='stale-without-sweep'`.execute(tx),
  );
  assert.equal(await channels.delivery.processNext(tenant), true);
  const stale = await scoped((tx) =>
    sql`select state,payload from km.channel_inbox
      where provider_event_id='stale-without-sweep'`.execute(tx),
  );
  assert.deepEqual(stale.rows, [{ state: "denied", payload: "" }]);
  console.log("F09-A3: retenção idempotente, dedup e isolamento aprovados");
  const sample = Buffer.from((await pdf("PDF contabilizado")).bytes);
  assert.equal((await measuredPdf(sample)).pages, 1);
  await receive("measured-media", {
    attachmentRefs: ["document.pdf", "document.txt"],
  });
  assert.equal(await channels.delivery.processNext(tenant), true);
  const usage = await scoped((tx) =>
    sql`select operation,units,unit_type,input_bytes,output_bytes
      from km.channel_media_usage order by unit_type`.execute(tx),
  );
  assert.deepEqual(
    usage.rows.map(({ unit_type, units }) => [unit_type, units]),
    [
      ["files", 1],
      ["pages", 1],
    ],
  );
  assert.ok(
    usage.rows.every((row) => row.input_bytes > 0 && row.output_bytes > 0),
  );
  const isolatedUsage = await db.inTenant(otherTenant, (tx) =>
    sql`select attachment_id from km.channel_media_usage`.execute(tx),
  );
  assert.deepEqual(isolatedUsage.rows, []);
  console.log("F09-B1: unidades observadas e isolamento aprovados");
  const wiki = async (path, body) => {
    const response = await fetch("http://127.0.0.1:3000/v1/" + path, {
      method: "POST",
      headers: {
        Authorization: "Bearer " + adminToken,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(body),
    });
    assert.ok(response.ok, path + ": " + response.status);
    return response.json();
  };
  const mediaSpace = await wiki("wiki/spaces", {
    title: "C6 Media Smoke",
    classification: "public",
  });
  const mediaPage = await wiki("wiki/pages", {
    spaceId: mediaSpace.id,
    title: "C6 Media",
    content: "Publicação de teste do canal",
    classification: "public",
  });
  const raw = Buffer.from((await pdf("PDF público do canal")).bytes);
  const asset = await wiki("wiki/pages/" + mediaPage.id + "/attachments", {
    filename: "sample.pdf",
    contentType: "application/pdf",
    data: raw.toString("base64"),
  });
  assert.equal(asset.scanState, "clean");
  const role = randomUUID();
  await scoped(async (tx) => {
    await sql`insert into km.identity_roles(tenant_id,id,name,actions)
      values(${tenant},${role},'C6 Media smoke publisher',array['content.publish'])`.execute(
      tx,
    );
    await sql`insert into km.identity_grants(tenant_id,id,role_id,member_id,resource_id,effect)
      values(${tenant},${randomUUID()},${role},${member},${mediaPage.id},'allow')`.execute(
      tx,
    );
  });
  const revision = mediaPage.revision ?? 1;
  const publication = await wiki(
    "editor/pages/" + mediaPage.id + "/publication",
    { revision, expectedRevision: revision },
  );
  let indexed = false;
  for (let attempt = 0; attempt < 40 && !indexed; attempt++) {
    const found = await scoped((tx) =>
      sql`select 1 from km.ingest_eligible where publication_id=${publication.id}`.execute(
        tx,
      ),
    );
    indexed = found.rows.length === 1;
    if (!indexed) await pause(500);
  }
  assert.ok(indexed);
  const command = "/arquivo " + mediaPage.id + " " + asset.id;
  await receive("public-media", { text: command });
  assert.equal(await channels.delivery.processNext(tenant), true);
  while (!sentMedia.length && (await channels.delivery.sendNext(tenant))) {
    // A B1 acknowledgement may be ahead of this delivery in the outbox.
  }
  assert.equal(sentMedia.length, 1);
  assert.deepEqual(sentMedia[0].bytes, raw);
  await receive("foreign-media", { text: command }, otherTenant);
  assert.equal(await channels.delivery.processNext(otherTenant), true);
  assert.equal(await channels.delivery.sendNext(otherTenant), false);
  await receive("withdrawn-media", { text: command });
  assert.equal(await channels.delivery.processNext(tenant), true);
  await scoped((tx) =>
    sql`update km.editor_publications set withdrawn_at=now() where id=${publication.id}`.execute(
      tx,
    ),
  );
  assert.equal(await channels.delivery.sendNext(tenant), true);
  assert.equal(sentMedia.length, 1);
  console.log("F09-B2: mídia publicada, isolamento e retirada aprovados");
  const preference = "/v1/notification-preferences/gap";
  const authA = "Bearer " + adminToken;
  const authB = "Bearer " + otherAdminToken;
  for (const auth of [authA, authB]) {
    await channels.dispatch(auth, "PUT", preference, {
      enabled: true,
      cadence: "daily",
    });
  }
  const schedule = preference + "/schedule";
  await channels.dispatch(authA, "PUT", schedule, {
    timezone: "UTC",
    hour: 3,
    weekday: 1,
  });
  await channels.dispatch(authB, "PUT", schedule, {
    timezone: "America/Sao_Paulo",
    hour: 6,
    weekday: 1,
  });
  const notices = async (org, recipient) => {
    return db.inTenant(org, async (tx) => {
      await sql`select km.record_channel_notice(${org},${recipient},'window-normal','gap',false,null),
        km.record_channel_notice(${org},${recipient},'window-critical','gap',true,null)`.execute(
        tx,
      );
      return (
        await sql`select event_key,available_at from km.channel_notifications
          where event_key in ('window-normal','window-critical') order by event_key`.execute(
          tx,
        )
      ).rows;
    });
  };
  const aBefore = await notices(tenant, member);
  const bBefore = await notices(otherTenant, otherMember);
  assert.ok(aBefore[0].available_at <= new Date());
  assert.ok(aBefore[1].available_at > new Date());
  assert.notDeepEqual(aBefore[1], bBefore[1]);
  await channels.dispatch(authA, "PUT", schedule, {
    timezone: "UTC",
    hour: 15,
    weekday: 1,
  });
  const aAfter = await notices(tenant, member);
  const bAfter = await notices(otherTenant, otherMember);
  assert.deepEqual(aAfter[0], aBefore[0]);
  assert.notDeepEqual(aAfter[1], aBefore[1]);
  assert.deepEqual(bAfter, bBefore);
  assert.equal(aAfter[1].available_at.getUTCHours(), 15);
  console.log("F09-B3: reprogramação, prioridade e isolamento aprovados");
  const metaSubject = "5511999999999";
  const proof = "x".repeat(43);
  const metaSecret = "disposable-app-secret";
  const token = "disposable-verification-token";
  const credential = await seal(
    JSON.stringify({
      apiVersion: "v25.0",
      accountId: "123",
      phoneId: "456",
      accessToken: "disposable-graph",
      appSecret: metaSecret,
      verifyToken: token,
    }),
    `channel-credential:${tenant}:${installation}`,
  );
  await scoped(async (tx) => {
    await sql`update km.channel_installations set provider='whatsapp',credential=${credential}
      where id=${installation}`.execute(tx);
    await sql`update km.channel_links set provider_subject=null,proof_digest=${digest(proof)},
      proof_until=now()+interval '5 minutes',expires_at=null where id=${link}`.execute(
      tx,
    );
  });
  const requests = [];
  let oauthExpired = false;
  const meta = new Channels(new Sessions(db), {
    whatsapp: new WhatsApp(async (url, init) => {
      assert.equal(url, "https://graph.facebook.com/v25.0/456/messages");
      assert.equal(init.headers.Authorization, "Bearer disposable-graph");
      requests.push(JSON.parse(init.body));
      if (oauthExpired)
        return Response.json({ error: { code: 190 } }, { status: 400 });
      return Response.json({ messages: [{ id: "wamid.outbound" }] });
    }),
  });
  const query = new URLSearchParams({
    "hub.mode": "subscribe",
    "hub.verify_token": token,
    "hub.challenge": "456123",
  });
  assert.equal(await meta.challenge(tenant, installation, query), "456123");
  const seconds = String(Math.floor(Date.now() / 1000));
  const message = (eventId, body, timestamp = seconds) => ({
    id: eventId,
    from: metaSubject,
    type: "text",
    timestamp,
    text: { body },
  });
  const sendHook = (value) => {
    const body = Buffer.from(
      JSON.stringify({
        object: "whatsapp_business_account",
        entry: [
          {
            id: "123",
            changes: [
              {
                field: "messages",
                value: {
                  metadata: { phone_number_id: "456" },
                  ...value,
                },
              },
            ],
          },
        ],
      }),
    );
    const signed = createHmac("sha256", metaSecret).update(body).digest("hex");
    return meta.receive(tenant, installation, body, {
      "x-hub-signature-256": "sha256=" + signed,
    });
  };
  const messages = [
    message("wamid.link", "/vincular " + proof),
    message("wamid.message", "Qual é a documentação autorizada?"),
  ];
  assert.equal((await sendHook({ messages })).duplicate, false);
  assert.equal((await sendHook({ messages })).duplicate, true);
  assert.equal(await meta.delivery.processNext(tenant), true);
  assert.equal(await meta.delivery.sendNext(tenant), true);
  assert.equal(requests.length, 1);
  const outbound = requests[0];
  assert.equal(outbound.to, metaSubject);
  await sendHook({
    statuses: [
      {
        id: "wamid.outbound",
        recipient_id: metaSubject,
        status: "read",
        biz_opaque_callback_data: outbound.biz_opaque_callback_data,
      },
    ],
  });
  const state = await scoped((tx) =>
    sql`select provider_status from km.channel_outbox
      where id=${outbound.biz_opaque_callback_data}`.execute(tx),
  );
  assert.deepEqual(state.rows, [{ provider_status: "read" }]);
  await sendHook({ messages: [message("wamid.feedback", "/util")] });
  assert.equal(await meta.delivery.processNext(tenant), true);
  const feedback = await scoped((tx) =>
    sql`select feedback from km.conversation_turns where channel_link_id=${link}
      and origin='whatsapp' order by created_at desc limit 1`.execute(tx),
  );
  assert.deepEqual(feedback.rows, [{ feedback: "helpful" }]);
  await scoped((tx) =>
    sql`update km.channel_inbox set provider_occurred_at=now()-interval '25 hours'
      where installation_id=${installation} and provider_occurred_at is not null`.execute(
      tx,
    ),
  );
  await sendHook({
    messages: [
      message("wamid.old", "Mensagem antiga", String(Number(seconds) - 90000)),
    ],
  });
  assert.equal(await meta.delivery.processNext(tenant), true);
  assert.equal(await meta.delivery.sendNext(tenant), true);
  assert.equal(requests.length, 1);
  await meta.delivery.sweep(tenant);
  const expiredWindow = await scoped((tx) =>
    sql`select provider_occurred_at,sender_digest from km.channel_inbox
      where provider_event_id='wamid.old'`.execute(tx),
  );
  assert.deepEqual(expiredWindow.rows, [
    { provider_occurred_at: null, sender_digest: null },
  ]);
  oauthExpired = true;
  await sendHook({ messages: [message("wamid.expired-token", "Olá")] });
  assert.equal(await meta.delivery.processNext(tenant), true);
  assert.equal(await meta.delivery.sendNext(tenant), true);
  const suspended = await scoped((tx) =>
    sql`select i.active,i.generation,l.revoked_at from km.channel_installations i
      join km.channel_links l on (l.tenant_id,l.installation_id)=(i.tenant_id,i.id)
      where i.id=${installation} and l.id=${link}`.execute(tx),
  );
  assert.equal(suspended.rows[0].active, false);
  assert.equal(suspended.rows[0].generation, 2);
  assert.ok(suspended.rows[0].revoked_at);
  await assert.rejects(
    sendHook({ messages: [message("wamid.after-suspension", "Olá")] }),
    { status: 404 },
  );
  console.log(
    "PKG-10: desafio, lotes, vínculo, janela e recibo Meta aprovados",
  );
  const teamsApp = randomUUID();
  const teamsDirectory = randomUUID();
  const teamsService = "https://smba.trafficmanager.net/amer/";
  const teamsSubject = "29:disposable-teams-user";
  const teamsCredential = await seal(
    JSON.stringify({
      appId: teamsApp,
      directoryId: teamsDirectory,
      serviceUrl: teamsService,
      clientSecret: "disposable-entra-secret",
    }),
    `channel-credential:${tenant}:${installation}`,
  );
  const teamsProof = "t".repeat(43);
  await scoped(async (tx) => {
    await sql`update km.channel_installations set provider='teams',credential=${teamsCredential},
      active=true,generation=generation+1 where id=${installation}`.execute(tx);
    await sql`update km.channel_links set provider_subject=null,revoked_at=null,expires_at=null,
      proof_digest=${digest(teamsProof)},proof_until=now()+interval '5 minutes' where id=${link}`.execute(
      tx,
    );
  });
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });
  const jwk = {
    ...publicKey.export({ format: "jwk" }),
    kid: "teams-disposable",
    endorsements: ["msteams"],
  };
  const teamsSends = [];
  const teams = new Channels(new Sessions(db), {
    teams: new Teams(async (url, init) => {
      if (url.includes("login.botframework.com"))
        return Response.json({ keys: [jwk] });
      if (url.includes("login.microsoftonline.com"))
        return Response.json({
          access_token: "disposable-teams",
          token_type: "Bearer",
        });
      assert.equal(
        url,
        teamsService + "v3/conversations/a%3Aprivate/activities",
      );
      assert.equal(init.headers.Authorization, "Bearer disposable-teams");
      teamsSends.push(JSON.parse(init.body));
      return Response.json({ id: "teams-provider-reply" });
    }),
  });
  const code = (value) =>
    Buffer.from(JSON.stringify(value)).toString("base64url");
  const now = Math.floor(Date.now() / 1000);
  const claims = code({
    iss: "https://api.botframework.com",
    aud: teamsApp,
    nbf: now - 5,
    exp: now + 300,
    serviceurl: teamsService,
  });
  const unsigned = code({ alg: "RS256", kid: jwk.kid }) + "." + claims;
  const signature = sign("sha256", Buffer.from(unsigned), privateKey).toString(
    "base64url",
  );
  const sendTeams = (activityId, attributes) => {
    const activity = {
      id: activityId,
      channelId: "msteams",
      serviceUrl: teamsService,
      from: { id: teamsSubject },
      recipient: { id: "28:" + teamsApp },
      channelData: { tenant: { id: teamsDirectory } },
      conversation: { id: "a:private", conversationType: "personal" },
      timestamp: new Date().toISOString(),
      type: "message",
      ...attributes,
    };
    return teams.receive(
      tenant,
      installation,
      Buffer.from(JSON.stringify(activity)),
      {
        authorization: "Bearer " + unsigned + "." + signature,
      },
    );
  };
  assert.equal(
    (await sendTeams("teams-link", { text: "/vincular " + teamsProof }))
      .duplicate,
    false,
  );
  assert.equal(
    (await sendTeams("teams-message", { text: "Olá" })).duplicate,
    false,
  );
  assert.equal(
    (await sendTeams("teams-message", { text: "Olá" })).duplicate,
    true,
  );
  assert.equal(await teams.delivery.processNext(tenant), true);
  assert.equal(await teams.delivery.sendNext(tenant), true);
  assert.equal(teamsSends.length, 1);
  await sendTeams("teams-read", {
    type: "event",
    name: "application/vnd.microsoft.readReceipt",
    value: { lastReadMessageId: "teams-provider-reply" },
  });
  const read = await scoped((tx) =>
    sql`select provider_status from km.channel_outbox where provider_ref='teams-provider-reply'`.execute(
      tx,
    ),
  );
  assert.deepEqual(read.rows, [{ provider_status: "read" }]);
  await sendTeams("teams-after", { text: "Outra pergunta" });
  assert.equal(await teams.delivery.processNext(tenant), true);
  await sendTeams("teams-uninstall", {
    type: "installationUpdate",
    action: "remove",
    timestamp: new Date(Date.now() + 1000).toISOString(),
  });
  assert.equal(await teams.delivery.sendNext(tenant), true);
  assert.equal(teamsSends.length, 1);
  console.log(
    "PKG-11: JWT, vínculo, dedup, resposta, recibo e desinstalação aprovados",
  );
} finally {
  try {
    await remove(tenant);
    await remove(otherTenant);
  } finally {
    await db.close();
  }
}

async function remove(organization) {
  await db.inTenant(organization, async (tx) => {
    const threads =
      await sql`delete from km.channel_threads where installation_id=${installation}
      returning conversation_id`.execute(tx);
    await sql`delete from km.channel_outbox where installation_id=${installation}`.execute(
      tx,
    );
    await sql`delete from km.channel_inbox where installation_id=${installation}`.execute(
      tx,
    );
    for (const { conversation_id } of threads.rows) {
      await sql`delete from km.conversation_attachments where conversation_id=${conversation_id}`.execute(
        tx,
      );
      await sql`delete from km.conversation_turns where conversation_id=${conversation_id}`.execute(
        tx,
      );
      await sql`delete from km.conversations where id=${conversation_id}`.execute(
        tx,
      );
    }
    await sql`delete from km.channel_links where id=${link}`.execute(tx);
    await sql`delete from km.channel_installations where id=${installation}`.execute(
      tx,
    );
  });
}
