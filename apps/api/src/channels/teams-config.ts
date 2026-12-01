import { IdentityError, id, input, string } from "../identity/security.js";

const connector = "https://smba.trafficmanager.net";
export const teamsIssuer = "https://api.botframework.com";
export const teamsKeys = "https://login.botframework.com/v1/.well-known/keys";

export type TeamsCredential = {
  appId: string;
  directoryId: string;
  clientSecret: string;
  serviceUrl: string;
  filesHost?: string;
};

export function teamsService(value: unknown) {
  let url: URL;
  try {
    url = new URL(string(value, 240));
  } catch {
    throw new IdentityError(400);
  }
  if (
    url.origin !== connector ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    !/^\/(teams|amer|emea|apac)\/$/.test(url.pathname)
  )
    throw new IdentityError(400);
  return url.href;
}

export function teamsCredential(raw: string): TeamsCredential {
  let decoded: unknown;
  try {
    decoded = JSON.parse(raw);
  } catch {
    throw new IdentityError(400);
  }
  const value = input(decoded);
  const filesHost =
    value.filesHost === undefined ? undefined : string(value.filesHost, 120);
  if (filesHost && !/^[a-z0-9]+(?:-my)?\.sharepoint\.com$/.test(filesHost))
    throw new IdentityError(400);
  return {
    ...(filesHost ? { filesHost } : {}),
    appId: id(value.appId),
    directoryId: id(value.directoryId),
    clientSecret: string(value.clientSecret, 4096),
    serviceUrl: teamsService(value.serviceUrl),
  };
}

export async function teamsAccessToken(
  fetcher: typeof fetch,
  credential: TeamsCredential,
) {
  const response = await fetcher(
    "https://login.microsoftonline.com/" +
      credential.directoryId +
      "/oauth2/v2.0/token",
    {
      method: "POST",
      body: new URLSearchParams({
        client_id: credential.appId,
        client_secret: credential.clientSecret,
        grant_type: "client_credentials",
        scope: teamsIssuer + "/.default",
      }),
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    },
  );
  if (
    response.status === 400 ||
    response.status === 401 ||
    response.status === 403
  )
    throw new IdentityError(401);
  if (!response.ok) throw new IdentityError(502);
  const token = input(await response.json());
  if (
    typeof token.token_type !== "string" ||
    token.token_type.toLowerCase() !== "bearer"
  )
    throw new IdentityError(502);
  return string(token.access_token, 8192);
}
