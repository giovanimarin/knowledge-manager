import { IdentityError, input, string } from "../identity/security.js";

export const graphOrigin = "https://graph.facebook.com";

export type WhatsAppCredential = {
  apiVersion: string;
  accountId: string;
  phoneId: string;
  accessToken: string;
  appSecret: string;
  verifyToken: string;
  notificationTemplate?: { name: string; language: string };
};

export function metaId(value: unknown) {
  const identifier = string(value, 32);
  if (!/^\d{1,32}$/.test(identifier)) throw new IdentityError(400);
  return identifier;
}

export function whatsappCredential(raw: string): WhatsAppCredential {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    throw new IdentityError(400);
  }
  const value = input(decoded);
  const apiVersion = string(value.apiVersion, 8);
  const verifyToken = string(value.verifyToken, 128);
  if (!/^v\d{2}\.0$/.test(apiVersion) || verifyToken.length < 24)
    throw new IdentityError(400);
  let notificationTemplate: WhatsAppCredential["notificationTemplate"];
  if (value.notificationTemplate !== undefined) {
    const template = input(value.notificationTemplate);
    const name = string(template.name, 128);
    const language = string(template.language, 8);
    if (
      !/^[a-z0-9_]+$/.test(name) ||
      !/^[a-z]{2,3}(?:_[A-Z]{2})?$/.test(language)
    )
      throw new IdentityError(400);
    notificationTemplate = { name, language };
  }
  return {
    apiVersion,
    accountId: metaId(value.accountId),
    phoneId: metaId(value.phoneId),
    accessToken: string(value.accessToken, 4096),
    appSecret: string(value.appSecret, 128),
    verifyToken,
    ...(notificationTemplate ? { notificationTemplate } : {}),
  };
}

export function graphRequest(
  fetcher: typeof fetch,
  credential: WhatsAppCredential,
  path: string,
  options: RequestInit = {},
) {
  return fetcher(graphOrigin + "/" + credential.apiVersion + "/" + path, {
    ...options,
    headers: {
      ...options.headers,
      Authorization: "Bearer " + credential.accessToken,
    },
    redirect: "error",
    signal: options.signal ?? AbortSignal.timeout(8000),
  });
}

export async function verifyWhatsAppAccount(
  fetcher: typeof fetch,
  credential: WhatsAppCredential,
) {
  let after: string | undefined;
  for (let page = 0; page < 10; page++) {
    const query = new URLSearchParams({ fields: "id", limit: "100" });
    if (after) query.set("after", after);
    const response = await graphRequest(
      fetcher,
      credential,
      credential.accountId + "/phone_numbers?" + query,
    ).catch(() => {
      throw new IdentityError(502);
    });
    if (!response.ok) throw new IdentityError(409);
    const result = (await response.json().catch(() => {
      throw new IdentityError(502);
    })) as {
      data?: { id?: unknown }[];
      paging?: { next?: unknown; cursors?: { after?: unknown } };
    };
    if (!Array.isArray(result.data)) throw new IdentityError(502);
    if (result.data.some((phone) => phone?.id === credential.phoneId)) return;
    const cursor = result.paging?.cursors?.after;
    if (!result.paging?.next || typeof cursor !== "string" || cursor === after)
      break;
    after = string(cursor, 1024);
  }
  throw new IdentityError(409);
}
