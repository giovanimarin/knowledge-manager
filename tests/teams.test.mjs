import assert from "node:assert/strict";
import { generateKeyPairSync, randomUUID, sign } from "node:crypto";
import test from "node:test";
import { Teams } from "../apps/api/dist/channels/teams.js";

const appId = randomUUID();
const directoryId = randomUUID();
const serviceUrl = "https://smba.trafficmanager.net/amer/";
const configured = JSON.stringify({
  appId,
  directoryId,
  serviceUrl,
  clientSecret: "disposable-entra-secret",
});
const { privateKey, publicKey } = generateKeyPairSync("rsa", {
  modulusLength: 2048,
});
const jwk = {
  ...publicKey.export({ format: "jwk" }),
  kid: "disposable-key",
  endorsements: ["msteams"],
};
const encoded = (value) =>
  Buffer.from(JSON.stringify(value)).toString("base64url");
function bearer(changes = {}) {
  const now = Math.floor(Date.now() / 1000);
  const head = encoded({ alg: "RS256", kid: jwk.kid });
  const data = encoded({
    iss: "https://api.botframework.com",
    aud: appId,
    nbf: now - 5,
    exp: now + 300,
    serviceurl: serviceUrl,
    ...changes,
  });
  const message = head + "." + data;
  const signature = sign("sha256", Buffer.from(message), privateKey);
  return {
    authorization: "Bearer " + message + "." + signature.toString("base64url"),
  };
}

function activity(changes = {}) {
  return Buffer.from(
    JSON.stringify({
      type: "message",
      id: "activity-1",
      channelId: "msteams",
      serviceUrl,
      timestamp: new Date().toISOString(),
      channelData: { tenant: { id: directoryId } },
      conversation: { id: "a:personal", conversationType: "personal" },
      from: { id: "29:sender" },
      recipient: { id: "28:" + appId },
      text: "Olá",
      ...changes,
    }),
  );
}

test("Teams rejects wrong audience, tenant, connector or collective audience", async () => {
  const adapter = new Teams(async (url, options) => {
    assert.equal(url, "https://login.botframework.com/v1/.well-known/keys");
    assert.equal(options.redirect, "error");
    return Response.json({ keys: [jwk] });
  });
  const [record] = await adapter.verify(activity(), bearer(), configured);
  assert.equal(record.senderRef, "29:sender");
  assert.equal(record.route.conversationId, "a:personal");
  await assert.rejects(
    adapter.verify(activity(), bearer({ aud: randomUUID() }), configured),
    {
      status: 401,
    },
  );
  await assert.rejects(
    adapter.verify(
      activity({ channelData: { tenant: { id: randomUUID() } } }),
      bearer(),
      configured,
    ),
    {
      status: 403,
    },
  );
  await assert.rejects(
    adapter.verify(
      activity(),
      bearer({ serviceurl: "https://smba.trafficmanager.net/emea/" }),
      configured,
    ),
    {
      status: 403,
    },
  );
  assert.deepEqual(
    await adapter.verify(
      activity({
        conversation: { id: "19:team", conversationType: "channel" },
      }),
      bearer(),
      configured,
    ),
    [],
  );
});

test("Teams binds a one-time proof and accepts only pinned hosted file references", async () => {
  const adapter = new Teams(async () => Response.json({ keys: [jwk] }));
  const proof = "a".repeat(43);
  const [link] = await adapter.verify(
    activity({ text: "/vincular " + proof }),
    bearer(),
    configured,
  );
  assert.equal(link.type, "link");
  assert.equal(link.text, proof);
  const [file] = await adapter.verify(
    activity({
      text: "",
      attachments: [
        {
          contentType: "image/png",
          contentUrl: serviceUrl + "v3/attachments/known/views/original",
        },
        { contentType: "image/png", contentUrl: "https://other.example/image" },
      ],
    }),
    bearer(),
    configured,
  );
  assert.deepEqual(file.attachmentRefs, ["png:known"]);
});

test("Teams Connector identifies accepted replies and never retries ambiguous submission", async () => {
  const ids = [];
  let fail = false;
  const adapter = new Teams(async (url, options) => {
    if (url.startsWith("https://login.microsoftonline.com/")) {
      assert.equal(
        options.body.get("scope"),
        "https://api.botframework.com/.default",
      );
      return Response.json({
        token_type: "Bearer",
        access_token: "disposable",
      });
    }
    assert.equal(url, serviceUrl + "v3/conversations/a%3Apersonal/activities");
    assert.equal(options.redirect, "error");
    const payload = JSON.parse(options.body);
    assert.equal(payload.text, "Resposta");
    assert.equal(payload.channelId, "msteams");
    assert.equal(payload.replyToId, "activity-1");
    ids.push(payload.conversation.id);
    if (fail) throw new Error("connection dropped");
    return Response.json({ id: "teams-message-1" });
  });
  const route = {
    conversationId: "a:personal",
    botId: "28:" + appId,
    activityId: "activity-1",
  };
  assert.deepEqual(
    await adapter.send(
      configured,
      "29:sender",
      randomUUID(),
      "Resposta",
      route,
    ),
    {
      providerId: "teams-message-1",
    },
  );
  fail = true;
  assert.equal(
    await adapter.send(
      configured,
      "29:sender",
      randomUUID(),
      "Resposta",
      route,
    ),
    "uncertain",
  );
  assert.deepEqual(ids, ["a:personal", "a:personal"]);
});

test("Teams file download keeps Connector tokens off the configured SharePoint origin", async () => {
  const host = "example-my.sharepoint.com";
  const withFiles = JSON.stringify({
    ...JSON.parse(configured),
    filesHost: host,
  });
  const url =
    "https://" +
    host +
    "/personal/user/_layouts/15/download.aspx?token=discard";
  const adapter = new Teams(async (destination, options) => {
    assert.equal(String(destination), url);
    assert.equal(options.headers, undefined);
    assert.equal(options.redirect, "error");
    return new Response(Buffer.from("document"), {
      headers: { "Content-Type": "application/pdf" },
    });
  });
  const result = await adapter.fetchAttachment(
    withFiles,
    "file:pdf:" + url,
    AbortSignal.timeout(1000),
  );
  assert.equal(result.contentType, "application/pdf");
  assert.equal(result.bytes.toString(), "document");
  await assert.rejects(
    adapter.fetchAttachment(
      withFiles,
      "file:pdf:https://other.sharepoint.com/_layouts/15/download.aspx",
      AbortSignal.timeout(1000),
    ),
    { status: 403 },
  );
});

test("Teams never submits group content after the Connector roster changes", async () => {
  let posts = 0;
  let members = ["29:one", "29:two", "29:unknown"];
  const adapter = new Teams(async (url) => {
    if (url.includes("login.microsoftonline.com"))
      return Response.json({ token_type: "Bearer", access_token: "fixture" });
    if (url.endsWith("/pagedmembers?pageSize=21"))
      return Response.json({ members: members.map((id) => ({ id })) });
    posts++;
    return Response.json({ id: "group-reply" });
  });
  const audience = { thread: "19:group", subjects: ["29:one", "29:two"] };
  const signal = AbortSignal.timeout(3000);
  const denied = await adapter.sendGroup(
    configured,
    audience,
    randomUUID(),
    "Privado",
    signal,
  );
  assert.equal(denied, "denied");
  assert.equal(posts, 0);
  members = ["29:one", "29:two"];
  const delivered = await adapter.sendGroup(
    configured,
    audience,
    randomUUID(),
    "Público",
    signal,
  );
  assert.deepEqual(delivered, { providerId: "group-reply" });
  assert.equal(posts, 1);
});
