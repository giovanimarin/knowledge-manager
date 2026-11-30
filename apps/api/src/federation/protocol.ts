import { SaxesParser } from "saxes";
import {
  createPrivateKey,
  createPublicKey,
  randomBytes,
  X509Certificate,
} from "node:crypto";
import {
  SAML,
  ValidateInResponseTo,
  InMemoryCacheProvider,
} from "@node-saml/node-saml";
import { createLocalJWKSet, jwtVerify, type JSONWebKeySet } from "jose";
import { digest, IdentityError, input, string } from "../identity/security.js";

export type Config = {
  issuer: string;
  entry: string;
  clientId: string;
  tokenUrl?: string;
  jwksUrl?: string;
  domain?: string;
  tenantClaim?: string;
  certificates?: string[];
  subjectAttribute?: string;
  emailAttribute?: string;
  groupAttribute: string;
  jit: boolean;
  groups: Record<string, string>;
  responseSigned?: boolean;
  signingCert?: string;
  tokenAuth?: "post" | "basic";
  logoutUrl?: string;
};
export type Protocol = "oidc" | "saml";
export type Principal = {
  subject: string;
  email: string | null;
  groups: string[];
  session?: string;
};
export const randomSecret = () => randomBytes(32).toString("base64url");

export function allowedUrl(value: unknown) {
  let url: URL;
  try {
    url = new URL(string(value, 2000));
  } catch {
    throw new IdentityError(400);
  }
  const origins = new Set(
    (process.env.KM_SSO_PROVIDER_ORIGINS ?? "").split(/\s*,\s*/),
  );
  if (
    url.protocol !== "https:" ||
    url.username ||
    url.password ||
    url.hash ||
    !origins.has(url.origin)
  )
    throw new IdentityError(400);
  return url;
}

export function publicOrigin() {
  const value = process.env.KM_SSO_PUBLIC_ORIGIN;
  if (!value) throw new IdentityError(409);
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    url.origin !== value ||
    url.username ||
    url.password
  )
    throw new IdentityError(409);
  return value;
}

export function configFrom(protocol: Protocol, raw: unknown): Config {
  const data = input(raw);
  const config: Config = {
    issuer: string(data.issuer, 1500),
    entry: allowedUrl(data.entry).href,
    clientId: string(data.clientId, 255),
    groupAttribute: string(data.groupAttribute ?? "groups", 255),
    jit: data.jit === true,
    groups: {},
  };
  for (const [name, group] of Object.entries(input(data.groups ?? {}))) {
    if (
      !name ||
      name.length > 255 ||
      typeof group !== "string" ||
      !/^[a-f0-9-]{36}$/i.test(group)
    )
      throw new IdentityError(400);
    Object.defineProperty(config.groups, name, {
      value: group,
      enumerable: true,
    });
  }
  if (Object.keys(config.groups).length > 100) throw new IdentityError(400);
  if (data.logoutUrl !== undefined && data.logoutUrl !== null)
    config.logoutUrl = allowedUrl(data.logoutUrl).href;
  if (protocol === "oidc") {
    allowedUrl(config.issuer);
    config.tokenUrl = allowedUrl(data.tokenUrl).href;
    config.tokenAuth = data.tokenAuth === "basic" ? "basic" : "post";
    config.jwksUrl = allowedUrl(data.jwksUrl).href;
    if (data.domain != null)
      config.domain = string(data.domain, 253).toLowerCase();
    if (data.tenantClaim != null)
      config.tenantClaim = string(data.tenantClaim, 128);
  } else {
    if (
      !Array.isArray(data.certificates) ||
      data.certificates.length < 1 ||
      data.certificates.length > 4
    )
      throw new IdentityError(400);
    config.certificates = data.certificates.map((value: unknown) => {
      try {
        return new X509Certificate(string(value, 16000)).toString();
      } catch {
        throw new IdentityError(400);
      }
    });
    if (data.subjectAttribute != null)
      config.subjectAttribute = string(data.subjectAttribute, 255);
    if (data.emailAttribute != null)
      config.emailAttribute = string(data.emailAttribute, 255);
    config.responseSigned = data.responseSigned !== false;
    if (data.signingCert != null) {
      try {
        config.signingCert = new X509Certificate(
          string(data.signingCert, 16000),
        ).toString();
      } catch {
        throw new IdentityError(400);
      }
    }
  }
  return config;
}

export function oidcStart(
  config: Config,
  callback: string,
  state: string,
  nonce: string,
  verifier: string,
) {
  const url = allowedUrl(config.entry);
  url.search = new URLSearchParams({
    client_id: config.clientId,
    response_type: "code",
    scope: "openid profile email",
    redirect_uri: callback,
    state,
    nonce,
    code_challenge: Buffer.from(digest(verifier), "hex").toString("base64url"),
    code_challenge_method: "S256",
    ...(config.domain ? { hd: config.domain } : {}),
  }).toString();
  return url.href;
}

async function jsonRequest(url: string, init?: RequestInit) {
  const response = await fetch(allowedUrl(url), {
    ...init,
    redirect: "error",
    signal: AbortSignal.timeout(5000),
  });
  if (!response.ok || !response.body) {
    await response.body?.cancel();
    throw new IdentityError(401);
  }
  const reader = response.body.getReader();
  const chunks: Buffer[] = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > 128000) throw new IdentityError(401);
      chunks.push(Buffer.from(part.value));
    }
  } finally {
    await reader.cancel();
  }
  return input(JSON.parse(Buffer.concat(chunks).toString("utf8")));
}

export async function verifyOidcToken(
  config: Config,
  value: string,
  keys: JSONWebKeySet,
  nonce: string,
) {
  const { payload } = await jwtVerify(value, createLocalJWKSet(keys), {
    issuer: config.issuer,
    audience: config.clientId,
    algorithms: ["RS256", "RS384", "RS512", "ES256", "ES384", "ES512", "PS256"],
    requiredClaims: ["sub", "exp", "iat", "nonce"],
    maxTokenAge: "10m",
    clockTolerance: 30,
  });
  if (
    payload.nonce !== nonce ||
    (Array.isArray(payload.aud) &&
      payload.aud.length > 1 &&
      payload.azp !== config.clientId) ||
    (payload.azp !== undefined && payload.azp !== config.clientId) ||
    (config.domain && payload.hd !== config.domain) ||
    (config.tenantClaim && payload.tid !== config.tenantClaim) ||
    payload.hasgroups ||
    (payload._claim_names &&
      typeof payload._claim_names === "object" &&
      Object.hasOwn(payload._claim_names, config.groupAttribute))
  )
    throw new IdentityError(401);
  return {
    subject: string(payload.sub, 512),
    email:
      payload.email_verified === true && typeof payload.email === "string"
        ? payload.email
        : null,
    groups: groups(payload[config.groupAttribute]),
    ...(typeof payload.sid === "string" ? { session: payload.sid } : {}),
  } satisfies Principal;
}

export async function oidcKeys(config: Config) {
  return (await jsonRequest(config.jwksUrl!)) as unknown as JSONWebKeySet;
}

export async function oidcFinish(
  config: Config,
  callback: string,
  code: string,
  nonce: string,
  verifier: string,
  secret: string | null,
) {
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    client_id: config.clientId,
    code,
    redirect_uri: callback,
    code_verifier: verifier,
  });
  if (secret && config.tokenAuth !== "basic") body.set("client_secret", secret);
  const basic =
    secret && config.tokenAuth === "basic"
      ? "Basic " +
        Buffer.from(
          encodeURIComponent(config.clientId) +
            ":" +
            encodeURIComponent(secret),
        ).toString("base64")
      : null;
  if (basic) body.delete("client_id");
  const tokens = await jsonRequest(config.tokenUrl!, {
    method: "POST",
    body,
    ...(basic ? { headers: { Authorization: basic } } : {}),
  });
  return verifyOidcToken(
    config,
    string(tokens.id_token, 32000),
    await oidcKeys(config),
    nonce,
  );
}

function groups(value: unknown) {
  if (value == null) return [];
  const entries = Array.isArray(value) ? value : [value];
  if (
    entries.length > 200 ||
    entries.some(
      (item) => typeof item !== "string" || !item || item.length > 255,
    )
  )
    throw new IdentityError(401);
  return [...new Set(entries as string[])];
}

function samlClient(
  config: Config,
  callback: string,
  cacheProvider: InMemoryCacheProvider,
  requestId: string,
  privateKey?: string | null,
  logoutCallback?: string,
) {
  const now = Date.now();
  const certificates = config.certificates?.filter((value) => {
    const cert = new X509Certificate(value);
    return Date.parse(cert.validFrom) <= now && Date.parse(cert.validTo) > now;
  });
  if (!certificates?.length) throw new IdentityError(401);
  return new SAML({
    ...(privateKey
      ? {
          privateKey,
          signatureAlgorithm: "sha256" as const,
          digestAlgorithm: "sha256",
        }
      : {}),
    ...(config.logoutUrl
      ? { logoutUrl: allowedUrl(config.logoutUrl).href }
      : {}),
    ...(logoutCallback ? { logoutCallbackUrl: logoutCallback } : {}),
    idpCert: certificates,
    issuer: config.clientId,
    audience: config.clientId,
    idpIssuer: config.issuer,
    callbackUrl: callback,
    entryPoint: allowedUrl(config.entry).href,
    wantAssertionsSigned: true,
    wantAuthnResponseSigned: config.responseSigned !== false,
    validateInResponseTo: ValidateInResponseTo.always,
    requestIdExpirationPeriodMs: 300000,
    acceptedClockSkewMs: 30000,
    maxAssertionAgeMs: 300000,
    disableRequestedAuthnContext: true,
    identifierFormat: "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent",
    generateUniqueId: () => requestId,
    cacheProvider,
  });
}

export function samlStart(
  config: Config,
  callback: string,
  state: string,
  requestId: string,
  privateKey?: string | null,
) {
  return samlClient(
    config,
    callback,
    new InMemoryCacheProvider({}),
    requestId,
    privateKey,
  ).getAuthorizeUrlAsync(state, undefined);
}

const samlNamespace = "urn:oasis:names:tc:SAML:2.0:assertion";
const protocolNamespace = "urn:oasis:names:tc:SAML:2.0:protocol";

function xmlScope(
  xml: string,
  root: string,
  namespace: string,
  callback: (path: string[], attrs: Record<string, string>) => void,
) {
  const parser = new SaxesParser({ xmlns: true });
  const path: string[] = [];
  parser.on("doctype", () => {
    throw new IdentityError(401);
  });
  parser.on("opentag", (tag) => {
    if (!path.length && (tag.local !== root || tag.uri !== namespace))
      throw new IdentityError(401);
    path.push(tag.uri === namespace ? tag.local : "");
    const attributes = Object.fromEntries(
      Object.values(tag.attributes)
        .filter((a) => !a.uri)
        .map((a) => [a.local, a.value]),
    );
    callback(path, attributes);
  });
  parser.on("closetag", () => {
    path.pop();
  });
  parser.write(xml).close();
}

export function validateSamlEnvelope(xml: string, callback: string) {
  xmlScope(xml, "Response", protocolNamespace, (path, attrs) => {
    if (path.length === 1 && attrs.Destination !== callback)
      throw new IdentityError(401);
  });
}

export function validateSignedRecipient(
  xml: string,
  callback: string,
  requestId: string,
  now = Date.now(),
) {
  let valid = false,
    assertionId: string | undefined;
  let bearer = false;
  xmlScope(xml, "Assertion", samlNamespace, (path, attrs) => {
    if (path.length === 1) assertionId = attrs.ID;
    if (path.join("/") === "Assertion/Subject/SubjectConfirmation")
      bearer = attrs.Method === "urn:oasis:names:tc:SAML:2.0:cm:bearer";
    if (
      bearer &&
      path.join("/") ===
        "Assertion/Subject/SubjectConfirmation/SubjectConfirmationData" &&
      attrs.Recipient === callback &&
      attrs.InResponseTo === requestId &&
      attrs.NotOnOrAfter &&
      Date.parse(attrs.NotOnOrAfter) > now - 30000 &&
      (!attrs.NotBefore || Date.parse(attrs.NotBefore) <= now + 30000)
    )
      valid = true;
  });
  if (!valid || !assertionId) throw new IdentityError(401);
  return string(assertionId, 512);
}

export async function samlFinish(
  config: Config,
  callback: string,
  response: string,
  requestId: string,
  started: string,
) {
  validateSamlEnvelope(
    Buffer.from(response, "base64").toString("utf8"),
    callback,
  );
  const cache = new InMemoryCacheProvider({});
  await cache.saveAsync(requestId, started);
  const { profile, loggedOut } = await samlClient(
    config,
    callback,
    cache,
    requestId,
  ).validatePostResponseAsync({ SAMLResponse: response });
  if (
    !profile ||
    loggedOut ||
    profile.issuer !== config.issuer ||
    (!config.subjectAttribute &&
      profile.nameIDFormat !==
        "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent")
  )
    throw new IdentityError(401);
  const subject = string(
    config.subjectAttribute ? profile[config.subjectAttribute] : profile.nameID,
    512,
  );
  const address = profile[config.emailAttribute ?? "email"] ?? profile.mail;
  return {
    principal: {
      subject,
      email: typeof address === "string" ? address : null,
      groups: groups(profile[config.groupAttribute]),
      ...(typeof profile.sessionIndex === "string"
        ? { session: profile.sessionIndex }
        : {}),
    } satisfies Principal,
    assertionId: validateSignedRecipient(
      string(profile.getAssertionXml?.(), 128000),
      callback,
      requestId,
    ),
  };
}

export async function oidcLogout(config: Config, value: string) {
  const { payload } = await jwtVerify(
    value,
    createLocalJWKSet(await oidcKeys(config)),
    {
      issuer: config.issuer,
      audience: config.clientId,
      algorithms: [
        "RS256",
        "RS384",
        "RS512",
        "ES256",
        "ES384",
        "ES512",
        "PS256",
      ],
      requiredClaims: ["jti", "iat", "events"],
      maxTokenAge: "5m",
      clockTolerance: 30,
    },
  );
  if (
    payload.nonce !== undefined ||
    !payload.events ||
    typeof payload.events !== "object" ||
    !Object.hasOwn(
      payload.events,
      "http://schemas.openid.net/event/backchannel-logout",
    ) ||
    (!payload.sid && !payload.sub)
  )
    throw new IdentityError(401);
  return {
    event: string(payload.jti, 512),
    subject: payload.sub ? string(payload.sub, 512) : null,
    session: payload.sid ? string(payload.sid, 512) : null,
  };
}

export function spMetadata(
  config: Config,
  url: string,
  privateKey: string | null = null,
  logoutCallback?: string,
) {
  return samlClient(
    config,
    url,
    new InMemoryCacheProvider({}),
    "metadata",
    privateKey,
    logoutCallback,
  ).generateServiceProviderMetadata(null, config.signingCert ?? null);
}

export function validateSigningKey(config: Config, key: string | null) {
  if (!config.signingCert && !key) return;
  if (!config.signingCert || !key) throw new IdentityError(400);
  try {
    const actual = createPublicKey(createPrivateKey(key)).export({
      type: "spki",
      format: "der",
    });
    const expected = new X509Certificate(config.signingCert).publicKey.export({
      type: "spki",
      format: "der",
    });
    if (!actual.equals(expected)) throw new Error("Private key mismatch");
  } catch {
    throw new IdentityError(400);
  }
}

export async function samlLogout(
  config: Config,
  acs: string,
  url: string,
  request: string,
) {
  xmlScope(
    Buffer.from(request, "base64").toString("utf8"),
    "LogoutRequest",
    protocolNamespace,
    (path, attrs) => {
      if (path.length !== 1) return;
      if (
        attrs.Destination !== url ||
        !attrs.IssueInstant ||
        Math.abs(Date.now() - Date.parse(attrs.IssueInstant)) > 300000 ||
        !Number.isFinite(Date.parse(attrs.IssueInstant))
      )
        throw new IdentityError(401);
    },
  );
  const { profile, loggedOut } = await samlClient(
    config,
    acs,
    new InMemoryCacheProvider({}),
    randomSecret(),
    null,
    url,
  ).validatePostRequestAsync({ SAMLRequest: request });
  if (!loggedOut || !profile || profile.issuer !== config.issuer)
    throw new IdentityError(401);
  const session = profile.sessionIndex ?? null;
  const subject = config.subjectAttribute ? null : profile.nameID;
  if (!session && !subject) throw new IdentityError(401);
  return { event: string(profile.ID, 512), session, subject };
}

export async function samlLogoutUrl(
  config: Config,
  acs: string,
  name: string,
  key?: string | null,
) {
  if (!config.logoutUrl || config.subjectAttribute) return null;
  return samlClient(
    config,
    acs,
    new InMemoryCacheProvider({}),
    "_" + randomSecret(),
    key,
  ).getLogoutUrlAsync(
    {
      issuer: config.issuer,
      nameID: name,
      nameIDFormat: "urn:oasis:names:tc:SAML:2.0:nameid-format:persistent",
    },
    "",
    {},
  );
}
