import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { AssumeRoleCommand, STSClient } from "@aws-sdk/client-sts";

const uuid =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const fields = [
  "tenant",
  "source",
  "provider",
  "target",
  "object",
  "version",
  "member",
  "principal",
  "policy",
  "credentialVersion",
];
const validText = (s) =>
  typeof s === "string" &&
  s.length > 0 &&
  s.length <= 400 &&
  !/[\x00-\x1f\x7f]/.test(s);
const providers = {
  notion: "notion-pat",
  gcs: "google-oauth",
  s3: "aws-role",
};

function checkScope(scope) {
  return (
    scope &&
    typeof scope === "object" &&
    Object.keys(scope).length === fields.length &&
    ["tenant", "source", "member"].every((key) =>
      uuid.test(scope[key] ?? ""),
    ) &&
    Object.hasOwn(providers, scope.provider) &&
    ["target", "object", "version", "principal"].every((key) =>
      validText(scope[key]),
    ) &&
    typeof scope.policy === "string" &&
    /^[0-9]{1,20}$/.test(scope.policy) &&
    Number.isSafeInteger(scope.credentialVersion) &&
    scope.credentialVersion > 0
  );
}

const matches = (a, b) => fields.every((key) => a[key] === b[key]);

export async function readPolicy(path) {
  const file = await open(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const stat = await file.stat();
    if (
      !stat.isFile() ||
      stat.mode & 0o077 ||
      stat.uid !== process.getuid() ||
      stat.size > 524288
    )
      throw new Error("Delegation policy must be a private regular file");
    const parts = [];
    let bytes = 0;
    for await (const part of file.createReadStream({ autoClose: false })) {
      bytes += part.length;
      if (bytes > 524288) throw new Error("Delegation policy exceeds limit");
      parts.push(part);
    }
    return JSON.parse(Buffer.concat(parts).toString("utf8"));
  } finally {
    await file.close();
  }
}

async function awsLease(grant) {
  const client = new STSClient({ region: grant.region, maxAttempts: 1 });
  try {
    return (
      await client.send(
        new AssumeRoleCommand({
          RoleArn: grant.roleArn,
          RoleSessionName: "km-native-proof",
          DurationSeconds: 900,
          ...(grant.externalId ? { ExternalId: grant.externalId } : {}),
          Policy: JSON.stringify({
            Version: "2012-10-17",
            Statement: [
              {
                Effect: "Allow",
                Action: ["s3:GetObject", "s3:GetObjectVersion"],
                Resource:
                  "arn:aws:s3:::" +
                  grant.scope.target +
                  "/" +
                  grant.scope.object,
              },
            ],
          }),
        }),
        { abortSignal: AbortSignal.timeout(900) },
      )
    ).Credentials;
  } finally {
    client.destroy();
  }
}

export function delegationBroker({
  policy,
  assume = awsLease,
  now = Date.now,
}) {
  const seen = new Map();
  return async ({ scope, challenge }) => {
    if (!checkScope(scope) || !uuid.test(challenge ?? ""))
      throw new Error("Invalid delegation scope");
    const time = now();
    for (const [nonce, until] of seen) if (until <= time) seen.delete(nonce);
    if (seen.has(challenge) || seen.size >= 2048)
      throw new Error("Delegation replay or limit");
    seen.set(challenge, time + 30000);
    const config = await policy();
    if (
      config?.version !== 1 ||
      !Array.isArray(config.grants) ||
      config.grants.length > 512
    )
      throw new Error("Invalid delegation policy");
    const candidates = config.grants.filter(
      (row) => checkScope(row?.scope) && matches(row.scope, scope),
    );
    const grant = candidates.length === 1 ? candidates[0] : null;
    if (
      !grant ||
      grant.kind !== providers[scope.provider] ||
      !Number.isSafeInteger(grant.expiresAt) ||
      grant.expiresAt <= now()
    )
      throw new Error("Delegation denied");
    const base = {
      scope,
      challenge,
      principal: scope.principal,
      lease: randomUUID(),
      expiresAt: Math.min(grant.expiresAt, now() + 60000),
    };
    if (grant.kind !== "aws-role") {
      if (
        typeof grant.token !== "string" ||
        !grant.token.trim() ||
        grant.token.length > 8192 ||
        /[\r\n]/.test(grant.token)
      )
        throw new Error("Invalid delegated token");
      return { ...base, kind: grant.kind, token: grant.token };
    }
    const role = /^([0-9]{12})\/AROA[A-Z0-9]+$/.exec(scope.principal);
    const arn =
      /^arn:aws:iam::([0-9]{12}):role\/[a-zA-Z0-9+=,.@_/-]{1,128}$/.exec(
        grant.roleArn ?? "",
      );
    // Reject IAM wildcard syntax in inline session policy resources.
    if (
      !role ||
      arn?.[1] !== role[1] ||
      !/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/.test(scope.target) ||
      /[*?$]/.test(scope.object) ||
      !/^[a-z0-9-]{3,40}$/.test(grant.region ?? "") ||
      (grant.externalId !== undefined &&
        !/^[a-zA-Z0-9_=,.@:/+-]{2,1224}$/.test(grant.externalId))
    )
      throw new Error("Unsafe role delegation");
    const c = await assume(grant);
    const refreshed = await policy();
    const current =
      refreshed?.version === 1 && Array.isArray(refreshed.grants)
        ? refreshed.grants.filter(
            (row) => checkScope(row?.scope) && matches(row.scope, scope),
          )
        : [];
    if (
      current.length !== 1 ||
      JSON.stringify(current[0]) !== JSON.stringify(grant)
    )
      throw new Error("Delegation changed during exchange");
    const expiry = Math.min(base.expiresAt, +new Date(c?.Expiration));
    if (
      !c?.AccessKeyId ||
      !c.SecretAccessKey ||
      !c.SessionToken ||
      !Number.isFinite(expiry) ||
      expiry <= now()
    )
      throw new Error("Temporary credentials unavailable");
    return {
      ...base,
      expiresAt: expiry,
      kind: "aws-session",
      region: grant.region,
      credentials: {
        accessKeyId: c.AccessKeyId,
        secretAccessKey: c.SecretAccessKey,
        sessionToken: c.SessionToken,
      },
    };
  };
}
