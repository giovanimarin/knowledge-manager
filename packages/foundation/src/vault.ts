import { hkdfSync } from "node:crypto";
import { compactDecrypt, CompactEncrypt } from "jose";
import { required } from "./configuration.js";

const key = (purpose: string) =>
  new Uint8Array(
    hkdfSync(
      "sha256",
      process.env.KM_IDENTITY_KEY || required("PGPASSWORD"),
      "knowledge-manager",
      purpose,
      32,
    ),
  );

export async function seal(secret: string, purpose = "identity-totp-v1") {
  return new CompactEncrypt(Buffer.from(secret))
    .setProtectedHeader({ alg: "dir", enc: "A256GCM" })
    .encrypt(key(purpose));
}

export async function unseal(encoded: string, purpose = "identity-totp-v1") {
  const result = await compactDecrypt(encoded, key(purpose), {
    keyManagementAlgorithms: ["dir"],
    contentEncryptionAlgorithms: ["A256GCM"],
  });
  return Buffer.from(result.plaintext).toString();
}

// Binds a stored key to one source of one organization.
export const sourceCredential = (tenant: string, source: string) =>
  `source-credential-v1:${tenant}:${source}`;
