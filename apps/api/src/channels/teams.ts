import { channelFetch } from "./whatsapp-network.js";
import { Activity } from "@microsoft/agents-activity";
import { createLocalJWKSet, decodeProtectedHeader, jwtVerify } from "jose";
import type { JSONWebKeySet } from "jose";
import type { ChannelMedia, GroupAudience } from "./delivery.js";
import type { ChannelAdapter, ChannelEvent, ChannelRoute } from "./channels.js";
import { IdentityError, input, string } from "../identity/security.js";
import {
  teamsAccessToken,
  teamsCredential,
  teamsIssuer,
  teamsKeys,
  teamsService,
} from "./teams-config.js";

type EndorsedKey = JSONWebKeySet["keys"][number] & {
  endorsements?: string[];
};

function teamsFileUrl(value: unknown, host: string | undefined) {
  if (!host || typeof value !== "string" || value.length > 1900) return null;
  try {
    const url = new URL(value);
    return url.origin === "https://" + host &&
      !url.username &&
      !url.password &&
      !url.hash &&
      /\/_layouts\/15\/download\.aspx$/i.test(url.pathname)
      ? url
      : null;
  } catch {
    return null;
  }
}

export class Teams implements ChannelAdapter {
  private keys?: { expires: number; keys: EndorsedKey[] };
  private refreshing: Promise<EndorsedKey[]> | undefined;

  constructor(
    private readonly fetcher: typeof fetch = channelFetch(
      "KM_TEAMS_RELAY_SOCKET",
    ),
  ) {}

  validateCredential(value: string) {
    teamsCredential(value);
  }

  async test(value: string) {
    await teamsAccessToken(this.fetcher, teamsCredential(value));
  }

  private async signingKeys() {
    if (this.keys && this.keys.expires > Date.now()) return this.keys.keys;
    if (!this.refreshing) {
      this.refreshing = (async () => {
        const response = await this.fetcher(teamsKeys, {
          redirect: "error",
          signal: AbortSignal.timeout(5000),
        });
        if (!response.ok) throw new IdentityError(502);
        const data = (await response.json()) as { keys?: EndorsedKey[] };
        if (!Array.isArray(data.keys) || data.keys.length > 64)
          throw new IdentityError(502);
        this.keys = { expires: Date.now() + 300000, keys: data.keys };
        return data.keys;
      })().finally(() => {
        this.refreshing = undefined;
      });
    }
    return this.refreshing;
  }

  async verify(
    raw: Buffer,
    headers: Readonly<Record<string, string>>,
    value: string,
  ): Promise<ChannelEvent[]> {
    const credential = teamsCredential(value);
    const bearer = /^Bearer ([A-Za-z0-9_.-]{1,16000})$/i.exec(
      headers.authorization ?? "",
    )?.[1];
    if (!bearer) throw new IdentityError(401);
    let requestedKey: string | undefined;
    try {
      const header = decodeProtectedHeader(bearer);
      if (header.alg === "RS256") requestedKey = header.kid;
    } catch {
      throw new IdentityError(401);
    }
    if (!requestedKey || requestedKey.length > 200)
      throw new IdentityError(401);
    const keys = (await this.signingKeys()).filter(
      (key) =>
        key.kid === requestedKey && key.endorsements?.includes("msteams"),
    );
    let service: unknown;
    try {
      const { payload } = await jwtVerify(bearer, createLocalJWKSet({ keys }), {
        issuer: teamsIssuer,
        audience: credential.appId,
        algorithms: ["RS256"],
        requiredClaims: ["exp", "nbf", "serviceurl"],
        clockTolerance: 60,
      });
      service = payload.serviceurl;
    } catch {
      throw new IdentityError(401);
    }
    let activity: Record<string, unknown>;
    try {
      activity = input(JSON.parse(raw.toString("utf8")));
      Activity.fromObject(activity);
    } catch {
      throw new IdentityError(400);
    }
    const conversation = input(activity.conversation);
    const channelData = input(activity.channelData);
    const directory = input(channelData.tenant);
    const recipient = input(activity.recipient);
    if (
      activity.channelId !== "msteams" ||
      directory.id !== credential.directoryId ||
      (conversation.tenantId !== undefined &&
        conversation.tenantId !== credential.directoryId) ||
      (recipient.id !== credential.appId &&
        recipient.id !== "28:" + credential.appId) ||
      teamsService(activity.serviceUrl) !== credential.serviceUrl ||
      teamsService(service) !== credential.serviceUrl
    )
      throw new IdentityError(403);

    const direct =
      conversation.conversationType === "personal" &&
      conversation.isGroup !== true;
    const collective = conversation.conversationType === "groupChat";
    if (!direct && !collective) return [];
    const occurredAt = Date.parse(string(activity.timestamp, 80));
    if (!Number.isFinite(occurredAt) || occurredAt > Date.now() + 300000)
      throw new IdentityError(400);
    const senderRef = string(input(activity.from).id, 200);
    const threadId = string(conversation.id, 220);
    const providerEventId = string(activity.id, 240);
    const route: ChannelRoute = {
      conversationId: threadId,
      botId: String(recipient.id),
      activityId: providerEventId,
    };
    const common = {
      providerEventId,
      senderRef,
      threadId,
      direct,
      ...(direct ? { route } : {}),
      occurredAt,
      attachmentRefs: [],
    };
    if (
      direct &&
      activity.type === "installationUpdate" &&
      activity.action === "remove"
    )
      return [{ ...common, type: "uninstall", text: "" }];
    if (
      direct &&
      activity.type === "event" &&
      activity.name === "application/vnd.microsoft.readReceipt"
    ) {
      const providerRef = string(input(activity.value).lastReadMessageId, 240);
      return [
        {
          providerEventId,
          senderRef,
          threadId,
          type: "receipt",
          text: "",
          attachmentRefs: [],
          receipt: { providerRef, status: "read" },
        },
      ];
    }
    if (activity.type !== "message") return [];
    const text = typeof activity.text === "string" ? activity.text.trim() : "";
    const proof = /^\/vincular ([A-Za-z0-9_-]{43})$/.exec(text);
    if (proof)
      return direct ? [{ ...common, type: "link", text: proof[1]! }] : [];
    const attachmentRefs = (
      Array.isArray(activity.attachments) ? activity.attachments : []
    )
      .flatMap((attachment: unknown) => {
        const file = input(attachment);
        const mime = file.contentType;
        if (mime === "application/vnd.microsoft.teams.file.download.info") {
          const info = input(file.content);
          const kind =
            info.fileType === "jpg" || info.fileType === "jpeg"
              ? "jpeg"
              : info.fileType === "png"
                ? "png"
                : info.fileType === "pdf"
                  ? "pdf"
                  : null;
          const url = teamsFileUrl(info.downloadUrl, credential.filesHost);
          return kind && url ? ["file:" + kind + ":" + url.href] : [];
        }
        const kind =
          mime === "image/png"
            ? "png"
            : mime === "image/jpeg"
              ? "jpeg"
              : mime === "application/pdf"
                ? "pdf"
                : null;
        const prefix = credential.serviceUrl + "v3/attachments/";
        if (
          !kind ||
          typeof file.contentUrl !== "string" ||
          !file.contentUrl.startsWith(prefix)
        )
          return [];
        const id = /^([A-Za-z0-9_=-]{1,160})\/views\/original$/.exec(
          file.contentUrl.slice(prefix.length),
        )?.[1];
        return id ? [kind + ":" + id] : [];
      })
      .slice(0, 3);
    if (!text && !attachmentRefs.length) return [];
    const action = /^(resume|review|contribute):[A-Za-z0-9_-]{43}$/.test(text);
    const feedback = text === "/util" || text === "/nao-util";
    return [
      {
        ...common,
        attachmentRefs,
        type: action || feedback ? "action" : "message",
        text: feedback
          ? "feedback:" + (text === "/util" ? "helpful" : "unhelpful")
          : text.slice(0, 1000),
      },
    ];
  }

  async fetchAttachment(value: string, reference: string, signal: AbortSignal) {
    const credential = teamsCredential(value);
    const hosted = /^(png|jpeg|pdf):([A-Za-z0-9_=-]{1,160})$/.exec(reference);
    const shared = /^file:(png|jpeg|pdf):(.+)$/.exec(reference);
    if (!hosted && !shared) throw new IdentityError(400);
    const kind = (hosted ?? shared)![1];
    const contentType = kind === "pdf" ? "application/pdf" : "image/" + kind;
    let response: Response;
    if (shared) {
      const url = teamsFileUrl(shared[2], credential.filesHost);
      if (!url) throw new IdentityError(403);
      // Teams supplies a short-lived, authenticated download URL. Never
      // forward the bot's Connector credential to SharePoint.
      response = await this.fetcher(url, { redirect: "error", signal });
    } else {
      const token = await teamsAccessToken(this.fetcher, credential);
      response = await this.fetcher(
        credential.serviceUrl +
          "v3/attachments/" +
          encodeURIComponent(hosted![2]!) +
          "/views/original",
        {
          headers: { Authorization: "Bearer " + token },
          redirect: "error",
          signal,
        },
      );
    }
    if (!response.ok || !response.body) throw new IdentityError(502);
    const actual = response.headers.get("content-type")?.split(";")[0]?.trim();
    if (actual !== contentType && actual !== "application/octet-stream")
      throw new IdentityError(400);
    const reader = response.body.getReader();
    const parts: Buffer[] = [];
    let length = 0;
    try {
      for (;;) {
        const next = await reader.read();
        if (next.done) break;
        length += next.value.length;
        if (length > 48000) throw new IdentityError(400);
        parts.push(Buffer.from(next.value));
      }
    } finally {
      await reader.cancel().catch(() => {});
    }
    if (!length) throw new IdentityError(400);
    return {
      filename: "teams-attachment." + (kind === "jpeg" ? "jpg" : kind),
      contentType,
      bytes: Buffer.concat(parts),
    };
  }

  async sendMedia(
    value: string,
    destination: string,
    key: string,
    media: ChannelMedia,
    signal: AbortSignal,
    route?: ChannelRoute,
  ) {
    if (
      !route ||
      !["application/pdf", "image/png", "image/jpeg"].includes(
        media.contentType,
      ) ||
      media.bytes.length < 1 ||
      media.bytes.length > 1048576
    )
      return "denied" as const;
    const credential = teamsCredential(value);
    let token: string;
    let providerId: string;
    try {
      token = await teamsAccessToken(this.fetcher, credential);
      const response = await this.fetcher(
        credential.serviceUrl +
          "v3/conversations/" +
          encodeURIComponent(route.conversationId) +
          "/attachments",
        {
          method: "POST",
          redirect: "error",
          signal,
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            type: media.contentType,
            name: media.filename,
            originalBase64: media.bytes.toString("base64"),
          }),
        },
      );
      if (response.status === 401) return "credential_rejected" as const;
      if (response.status === 429 || response.status >= 500)
        return "retry" as const;
      if (!response.ok) return "denied" as const;
      providerId = string(input(await response.json()).id, 160);
    } catch (error) {
      return error instanceof IdentityError && error.status === 401
        ? ("credential_rejected" as const)
        : ("retry" as const);
    }
    return this.send(
      value,
      destination,
      key,
      "",
      route,
      [
        {
          contentType: media.contentType,
          name: media.filename,
          contentUrl:
            credential.serviceUrl +
            "v3/attachments/" +
            encodeURIComponent(providerId) +
            "/views/original",
        },
      ],
      token,
    );
  }

  async readAudience(value: string, thread: string, signal: AbortSignal) {
    const credential = teamsCredential(value);
    try {
      const token = await teamsAccessToken(this.fetcher, credential);
      return await this.members(credential, thread, token, signal);
    } catch {
      return [];
    }
  }

  private async members(
    credential: ReturnType<typeof teamsCredential>,
    thread: string,
    token: string,
    signal: AbortSignal,
  ) {
    const response = await this.fetcher(
      credential.serviceUrl +
        "v3/conversations/" +
        encodeURIComponent(string(thread, 220)) +
        "/pagedmembers?pageSize=21",
      {
        headers: { Authorization: "Bearer " + token },
        redirect: "error",
        signal,
      },
    );
    if (!response.ok) throw new IdentityError(403);
    const page = input(await response.json());
    const rows = page.members;
    if (
      page.continuationToken ||
      !Array.isArray(rows) ||
      rows.length < 2 ||
      rows.length > 21
    )
      throw new IdentityError(403);
    return rows
      .map((item: unknown) => string(input(item).id, 200))
      .filter(
        (id) => id !== credential.appId && id !== "28:" + credential.appId,
      );
  }

  async sendGroup(
    value: string,
    audience: GroupAudience,
    _key: string,
    text: string,
    signal: AbortSignal,
  ) {
    const credential = teamsCredential(value);
    let token: string;
    try {
      token = await teamsAccessToken(this.fetcher, credential);
    } catch (error) {
      return error instanceof IdentityError && error.status === 401
        ? ("credential_rejected" as const)
        : ("retry" as const);
    }
    const roster = await this.members(
      credential,
      audience.thread,
      token,
      signal,
    ).catch(() => null);
    if (
      !roster ||
      JSON.stringify(roster.sort()) !==
        JSON.stringify([...audience.subjects].sort())
    )
      return "denied" as const;
    const activity = Activity.fromObject({
      type: "message",
      channelId: "msteams",
      serviceUrl: credential.serviceUrl,
      from: { id: "28:" + credential.appId },
      conversation: {
        id: audience.thread,
        conversationType: "groupChat",
        isGroup: true,
      },
      channelData: { tenant: { id: credential.directoryId } },
      textFormat: "plain",
      text: string(text, 10000),
    });
    return this.submit(credential, audience.thread, token, activity, signal);
  }

  async send(
    value: string,
    destination: string,
    _key: string,
    text: string,
    route?: ChannelRoute,
    attachments: {
      contentType: string;
      name: string;
      contentUrl: string;
    }[] = [],
    accessToken?: string,
  ) {
    if (!route || (!text.trim() && !attachments.length) || text.length > 10000)
      return "denied" as const;
    const credential = teamsCredential(value);
    if (
      route.botId !== credential.appId &&
      route.botId !== "28:" + credential.appId
    )
      return "denied" as const;
    let token: string;
    try {
      token = accessToken ?? (await teamsAccessToken(this.fetcher, credential));
    } catch (error) {
      return error instanceof IdentityError && error.status === 401
        ? ("credential_rejected" as const)
        : ("retry" as const);
    }
    const activity = Activity.fromObject({
      type: "message",
      channelId: "msteams",
      serviceUrl: credential.serviceUrl,
      from: { id: route.botId },
      recipient: { id: destination },
      conversation: { id: route.conversationId, conversationType: "personal" },
      channelData: { tenant: { id: credential.directoryId } },
      ...(route.activityId ? { replyToId: route.activityId } : {}),
      textFormat: "plain",
      attachments,
      text,
    });
    return this.submit(credential, route.conversationId, token, activity);
  }

  private async submit(
    credential: ReturnType<typeof teamsCredential>,
    conversationId: string,
    token: string,
    activity: Activity,
    signal = AbortSignal.timeout(8000),
  ) {
    try {
      const response = await this.fetcher(
        credential.serviceUrl +
          "v3/conversations/" +
          encodeURIComponent(conversationId) +
          "/activities",
        {
          method: "POST",
          redirect: "error",
          signal,
          headers: {
            Authorization: "Bearer " + token,
            "Content-Type": "application/json",
          },
          body: activity.toJsonString(),
        },
      );
      if (response.status === 401) return "credential_rejected" as const;
      if (response.status === 429) return "retry" as const;
      if (response.status >= 500) return "uncertain" as const;
      if (!response.ok) return "denied" as const;
      const result = input(await response.json());
      return typeof result.id === "string" &&
        result.id.length > 0 &&
        result.id.length <= 240
        ? { providerId: result.id }
        : ("uncertain" as const);
    } catch {
      return "uncertain" as const;
    }
  }
}
