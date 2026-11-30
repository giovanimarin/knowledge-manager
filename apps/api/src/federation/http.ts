import type { IncomingMessage, ServerResponse } from "node:http";
import { id, input, IdentityError } from "../identity/security.js";
import { publicOrigin, randomSecret } from "./protocol.js";
import type { Federation } from "./federation.js";

const cookie = "__Host-km-sso=";
const attributes = "; Path=/; HttpOnly; Secure; SameSite=None; Max-Age=";

export async function publicSso(
  federation: Federation,
  req: IncomingMessage,
  res: ServerResponse,
  path: string,
  raw: unknown,
) {
  const query = new URL(req.url ?? "/", "http://localhost").searchParams;
  const route =
    /^\/v1\/sso\/([^/]+)\/(start|callback|acs|metadata|backchannel|slo)$/.exec(
      path,
    );
  const browser = () => {
    const values = (req.headers.cookie ?? "")
      .split(";")
      .map((value) => value.trim())
      .filter((value) => value.startsWith(cookie));
    const value = values[0]?.slice(cookie.length);
    if (values.length !== 1 || !value || !/^[A-Za-z0-9_-]{43}$/.test(value))
      throw new IdentityError(401);
    return value;
  };
  const send = (body: unknown) =>
    res
      .writeHead(200, {
        "Content-Type": "application/json",
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      })
      .end(JSON.stringify(body));
  if (path === "/v1/sso/providers" && req.method === "GET") {
    send(await federation.providers(id(query.get("tenant"))));
    return true;
  }
  if (path === "/v1/sso/redeem" && req.method === "POST") {
    if (req.headers.origin !== publicOrigin()) throw new IdentityError(403);
    const credentials = await federation.redeem(input(raw).proof, browser());
    res.setHeader("Set-Cookie", cookie + attributes + "0");
    send(credentials);
    return true;
  }
  if (!route) return false;
  const key = id(route[1]);
  if (route[2] === "start" && (req.method === "GET" || req.method === "POST")) {
    publicOrigin();
    if (
      req.headers["sec-fetch-site"] &&
      req.headers["sec-fetch-site"] !== "same-origin"
    )
      throw new IdentityError(403);
    const binding = randomSecret();
    const result = await federation.start(
      id(query.get("tenant")),
      key,
      binding,
      req.socket.remoteAddress ?? "unknown",
      req.headers.authorization,
      req.method === "POST" ? input(raw).invitation : undefined,
    );
    res.setHeader("Set-Cookie", cookie + binding + attributes + "360");
    send(result);
    return true;
  }
  if (route[2] === "metadata" && req.method === "GET") {
    const xml = await federation.metadata(id(query.get("tenant")), key);
    res
      .writeHead(200, {
        "Content-Type": "application/samlmetadata+xml",
        "Cache-Control": "no-store",
      })
      .end(xml);
    return true;
  }
  if (route[2] === "slo" && req.method === "POST") {
    send(
      await federation.backchannel(
        id(query.get("tenant")),
        key,
        input(raw).SAMLRequest,
        "saml",
      ),
    );
    return true;
  }
  if (route[2] === "backchannel" && req.method === "POST") {
    send(
      await federation.backchannel(
        id(query.get("tenant")),
        key,
        input(raw).logout_token,
      ),
    );
    return true;
  }
  if (
    (route[2] === "callback" && req.method === "GET") ||
    (route[2] === "acs" && req.method === "POST")
  ) {
    let location = "/#ssoError=1";
    try {
      const saml = route[2] === "acs";
      const body = saml ? input(raw) : null;
      const state = saml ? body?.RelayState : query.get("state");
      const value = saml ? body?.SAMLResponse : query.get("code");
      const proof = await federation.finish(
        saml ? "saml" : "oidc",
        key,
        state,
        browser(),
        value,
        req.socket.remoteAddress ?? "unknown",
      );
      location = "/#sso=" + encodeURIComponent(proof);
    } catch {
      /* Redirect without token or provider error details. */
    }
    res
      .writeHead(303, {
        Location: location,
        "Cache-Control": "no-store",
        "Referrer-Policy": "no-referrer",
      })
      .end();
    return true;
  }
  return false;
}
