import { importPKCS8, SignJWT } from "jose";

// Google validates the audience. A key file cannot redirect it elsewhere.
const audience = "https://oauth2.googleapis.com/token";

export function googleKey(value: string) {
  try {
    const parsed = JSON.parse(value) as Record<string, unknown>;
    const { client_email: email, private_key: secret } = parsed;
    if (
      parsed.type === "service_account" &&
      typeof email === "string" &&
      /^[^@\s]{1,100}@[^@\s]{1,200}$/.test(email) &&
      typeof secret === "string" &&
      secret.startsWith("-----BEGIN PRIVATE KEY-----")
    )
      return { email, secret };
  } catch {
    // The caller reports an invalid key without repeating it.
  }
  return null;
}

export async function googleAssertion(value: string, scope: string) {
  const key = googleKey(value);
  if (!key) throw new Error("Invalid Google key");
  return new SignJWT({ scope })
    .setProtectedHeader({ alg: "RS256", typ: "JWT" })
    .setIssuer(key.email)
    .setAudience(audience)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(await importPKCS8(key.secret, "RS256"));
}
