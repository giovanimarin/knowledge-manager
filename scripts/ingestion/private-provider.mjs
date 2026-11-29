import { GetCallerIdentityCommand, STSClient } from "@aws-sdk/client-sts";
import {
  GetObjectCommand,
  HeadObjectCommand,
  S3Client,
} from "@aws-sdk/client-s3";

const notionVersion = "2026-03-11";
const same = (a, b) => typeof a === "string" && a === b;
const safePart = (value) =>
  typeof value === "string" && value.length > 0 && value.length <= 400;

export async function providerAllows(
  scope,
  delegate,
  request = fetch,
  makeS3 = (config) => new S3Client(config),
  makeSts = (config) => new STSClient(config),
) {
  if (
    !delegate ||
    delegate.principal !== scope.principal ||
    !Number.isFinite(delegate.expiresAt) ||
    delegate.expiresAt <= Date.now() ||
    ![scope.object, scope.version, scope.target].every(safePart)
  )
    return false;
  try {
    const get = async (url, headers) => {
      const response = await request(url, {
        headers,
        redirect: "error",
        signal: AbortSignal.timeout(1600),
      });
      if (!response.ok) throw new Error("Origin denied");
      let size = 0;
      const parts = [];
      for await (const chunk of response.body) {
        if ((size += chunk.length) > 262144)
          throw new Error("Origin response exceeds bound");
        parts.push(chunk);
      }
      return JSON.parse(Buffer.concat(parts).toString("utf8"));
    };
    if (scope.provider === "notion" && delegate.kind === "notion-pat") {
      if (!/^[a-f0-9-]{32,36}$/i.test(scope.object)) return false;
      const headers = {
        Authorization: "Bearer " + delegate.token,
        "Notion-Version": notionVersion,
      };
      const identity = await get("https://api.notion.com/v1/users/me", headers);
      if (identity.type !== "person" || !same(identity.id, scope.principal))
        return false;
      const page = await get(
        "https://api.notion.com/v1/pages/" + encodeURIComponent(scope.object),
        headers,
      );
      return (
        same(page.id, scope.object) &&
        same(page.last_edited_time, scope.version) &&
        page.archived === false &&
        page.in_trash === false
      );
    }
    if (scope.provider === "gcs" && delegate.kind === "google-oauth") {
      if (!/^[0-9]{1,24}$/.test(scope.version)) return false;
      const headers = { Authorization: "Bearer " + delegate.token };
      const identity = await get(
        "https://openidconnect.googleapis.com/v1/userinfo",
        headers,
      );
      if (!same(identity.sub, scope.principal)) return false;
      const path =
        "https://storage.googleapis.com/storage/v1/b/" +
        encodeURIComponent(scope.target) +
        "/o/" +
        encodeURIComponent(scope.object);
      const object = await get(path, headers);
      if (
        !same(object.generation, scope.version) ||
        !same(object.bucket, scope.target) ||
        !same(object.name, scope.object)
      )
        return false;
      const media = await request(
        path + "?alt=media&generation=" + scope.version,
        {
          headers: { ...headers, Range: "bytes=0-0" },
          redirect: "error",
          signal: AbortSignal.timeout(1600),
        },
      );
      await media.body?.cancel();
      return (
        media.status === 206 &&
        media.headers.get("x-goog-generation") === scope.version
      );
    }
    if (scope.provider === "s3" && delegate.kind === "aws-session") {
      if (
        !delegate.credentials?.sessionToken ||
        !/^[a-z0-9-]+$/.test(delegate.region ?? "")
      )
        return false;
      const expected = JSON.parse(scope.version);
      if (
        !safePart(expected.versionId) ||
        !/^"[^"\r\n]{1,100}"$/.test(expected.etag)
      )
        return false;
      const role = /^(\d{12})\/(AROA[A-Z0-9]+)$/.exec(scope.principal);
      if (!role) return false;
      const config = {
        region: delegate.region,
        credentials: delegate.credentials,
        maxAttempts: 1,
      };
      const sts = makeSts(config);
      try {
        const caller = await sts.send(new GetCallerIdentityCommand({}), {
          abortSignal: AbortSignal.timeout(1600),
        });
        if (
          caller.Account !== role[1] ||
          caller.UserId?.split(":")[0] !== role[2] ||
          !caller.Arn?.startsWith("arn:aws:sts::" + role[1] + ":assumed-role/")
        )
          return false;
      } finally {
        sts.destroy();
      }
      const client = makeS3(config);
      try {
        const head = await client.send(
          new HeadObjectCommand({
            Bucket: scope.target,
            Key: scope.object,
            IfMatch: expected.etag,
          }),
          { abortSignal: AbortSignal.timeout(1600) },
        );
        if (
          !same(head.VersionId, expected.versionId) ||
          !same(head.ETag, expected.etag)
        )
          return false;
        const result = await client.send(
          new GetObjectCommand({
            Bucket: scope.target,
            Key: scope.object,
            VersionId: expected.versionId,
            IfMatch: expected.etag,
            Range: "bytes=0-0",
          }),
          { abortSignal: AbortSignal.timeout(2300) },
        );
        result.Body?.destroy?.();
        return (
          same(result.VersionId, expected.versionId) &&
          same(result.ETag, expected.etag)
        );
      } finally {
        client.destroy();
      }
    }
  } catch {
    return false;
  }
  return false;
}
