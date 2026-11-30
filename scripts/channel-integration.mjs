import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import {
  Dependencies,
  sql,
} from "./api/node_modules/@km/foundation/dist/index.js";
import { Channels } from "./api/dist/channels/channels.js";
import { seal } from "./api/dist/identity/security.js";
import { Sessions } from "./api/dist/identity/sessions.js";

assert.equal(process.env.KM_EXECUTION_CLASS, "disposable-smoke");
const [, , tenant, member] = process.argv;
const db = new Dependencies();
const installation = randomUUID();
const link = randomUUID();
const subject = "channel-smoke-subject";
let sends = 0;
const deliveryKeys = [];
const channels = new Channels(new Sessions(db), {
  slack: {
    async verify(raw, headers, credential) {
      assert.equal(credential, "disposable-lab-credential");
      assert.equal(headers["x-test-source"], "signed-fixture");
      return JSON.parse(raw.toString("utf8"));
    },
    async test() {},
    async send(_credential, destination, key, text) {
      assert.equal(destination, subject);
      assert.ok(text.length > 0);
      deliveryKeys.push(key);
      return ++sends === 1 ? "retry" : "sent";
    },
  },
});

const scoped = (action) => db.inTenant(tenant, action);
const receive = (key) =>
  channels.receive(
    tenant,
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
      }),
    ),
    { "x-test-source": "signed-fixture" },
  );

try {
  const credential = await seal(
    "disposable-lab-credential",
    `channel-credential:${tenant}:${installation}`,
  );
  await scoped(async (tx) => {
    await sql`insert into km.channel_installations(tenant_id,id,provider,name,credential,link_days,active)
      values(${tenant},${installation},'slack','Smoke C6',${credential},30,true)`.execute(
      tx,
    );
    await sql`insert into km.channel_links
      (tenant_id,id,installation_id,member_id,proof_digest,proof_until,provider_subject,expires_at)
      values(${tenant},${link},${installation},${member},'unused',now(),${subject},now()+interval '1 day')`.execute(
      tx,
    );
  });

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

  await receive("revocation");
  assert.equal(await channels.delivery.processNext(tenant), true);
  await scoped((tx) =>
    sql`update km.channel_links set revoked_at=now() where id=${link}`.execute(
      tx,
    ),
  );
  assert.equal(await channels.delivery.sendNext(tenant), true);
  assert.equal(sends, 2);
  const states = await scoped((tx) =>
    sql`select state from km.channel_outbox where installation_id=${installation} order by state`.execute(
      tx,
    ),
  );
  assert.deepEqual(
    states.rows.map(({ state }) => state),
    ["denied", "sent"],
  );
  console.log(
    "C6: dedup, turno C4, retry idempotente e revogação comprovados no banco descartável",
  );
} finally {
  await scoped(async (tx) => {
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
  await db.close();
}
