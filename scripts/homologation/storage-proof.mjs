import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import { providerAllows } from "../ingestion/private-provider.mjs";

const [file, output] = process.argv.slice(2);
const result = { suite: "storage-native-proof", status: "blocked", checks: [] };
try {
  const { provider, target, object, version, allowed, denied } = JSON.parse(
    readFileSync(file, "utf8"),
  );
  assert.equal(process.env.KM_STORAGE_ZERO_COST, "confirmed");
  assert.ok(
    ["gcs", "s3"].includes(provider) &&
      /^km-pkg05-[a-z0-9-]+$/.test(target) &&
      /^synthetic\/[a-zA-Z0-9._/-]+$/.test(object) &&
      !object.includes(".."),
  );
  const kind = provider === "gcs" ? "google-oauth" : "aws-session";
  assert.ok(
    allowed.principal !== denied.principal &&
      [allowed, denied].every(
        (row) =>
          row.kind === kind &&
          row.principal &&
          row.expiresAt > Date.now() &&
          row.expiresAt < Date.now() + 3600000 &&
          (provider === "gcs"
            ? typeof row.token === "string" && row.token
            : row.credentials?.sessionToken),
      ),
  );
  const scope = {
    provider,
    target,
    object,
    version,
    principal: allowed.principal,
  };
  assert.equal(
    await providerAllows(scope, allowed),
    true,
    "Expected proof under authorized identity",
  );
  result.checks.push("exact-version-authorized");
  assert.equal(
    await providerAllows({ ...scope, principal: denied.principal }, denied),
    false,
    "Identity declared denied must not read the object",
  );
  result.checks.push("declared-denied-identity");
  assert.equal(
    await providerAllows(scope, denied),
    false,
    "Lease must not cross principal",
  );
  result.checks.push("principal-mismatch-rejected");
  result.status = "proof-subset-passed";
} catch {
  process.exitCode = 1;
  console.error(
    "Storage proof blocked or incomplete. Credentials and provider payloads suppressed.",
  );
}
if (output)
  writeFileSync(output, JSON.stringify(result, null, 2) + "\n", {
    mode: 0o600,
  });
