import { createHash } from "node:crypto";
import { googleAssertion, maxSourceFile } from "@km/foundation";
import {
  body,
  gateway,
  json,
  maxFiles,
  SourceProblem,
  wanted,
  type Connected,
  type Fetch,
  type Provider,
} from "./provider.js";

function refuse(response: Response): never {
  void response.body?.cancel();
  if (response.status === 401) throw new SourceProblem("key_rejected", true);
  if (response.status === 403 || response.status === 404)
    throw new SourceProblem("not_found", true);
  if (response.status === 429)
    throw new SourceProblem("rate_limited", false, 300000);
  throw new SourceProblem("unavailable");
}

export function gcs(request?: Fetch): Provider {
  const send = gateway(request);
  const tokens = new Map<string, { value: string; until: number }>();

  async function authorization(source: Connected) {
    // Without a key, only a bucket that is public can be read.
    if (!source.credential) return {};
    const id = createHash("sha256").update(source.credential).digest("hex");
    let token = tokens.get(id);
    if (!token || token.until < Date.now()) {
      let assertion;
      try {
        assertion = await googleAssertion(
          source.credential,
          "https://www.googleapis.com/auth/devstorage.read_only",
        );
      } catch {
        throw new SourceProblem("key_rejected", true);
      }
      const response = await send("/google-token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer",
          assertion,
        }).toString(),
      });
      if (response.status === 400 || response.status === 401) {
        void response.body?.cancel();
        throw new SourceProblem("key_rejected", true);
      }
      if (!response.ok) refuse(response);
      const { access_token: value } = await json(response, 16384);
      if (typeof value !== "string") throw new SourceProblem("unavailable");
      if (tokens.size > 100) tokens.clear();
      token = { value, until: Date.now() + 30 * 60000 };
      tokens.set(id, token);
    }
    return { Authorization: "Bearer " + token.value };
  }

  const objects = (source: Connected) =>
    "/gcs/storage/v1/b/" + encodeURIComponent(source.target) + "/o";

  return {
    // A bucket may allow listing and refuse reading.
    separateRead: true,

    async list(source) {
      const headers = await authorization(source);
      const files = [];
      let skipped = 0;
      let next: string | null = null;
      for (let page = 0; ; page++) {
        const query = new URLSearchParams({
          maxResults: "1000",
          fields: "items(name,generation,size),nextPageToken",
          ...(source.folder ? { prefix: source.folder + "/" } : {}),
          ...(next ? { pageToken: next } : {}),
        });
        const response = await send(objects(source) + "?" + query, { headers });
        if (!response.ok) refuse(response);
        const { items = [], nextPageToken } = await json(response);
        if (!Array.isArray(items)) throw new SourceProblem("unavailable");
        for (const item of items as Record<string, unknown>[]) {
          const { name, generation, size } = item;
          if (typeof name !== "string" || name.endsWith("/")) continue;
          if (
            typeof generation !== "string" ||
            !/^\d{1,24}$/.test(generation) ||
            !wanted(name, Number(size), source.folder)
          ) {
            skipped++;
            continue;
          }
          files.push({ key: name, version: generation, url: null });
        }
        if (files.length > maxFiles || page >= 20)
          throw new SourceProblem("too_many_files", true);
        if (nextPageToken === undefined) break;
        if (typeof nextPageToken !== "string")
          throw new SourceProblem("unavailable");
        next = nextPageToken;
      }
      const cursor = createHash("sha256")
        .update(JSON.stringify(files.map(({ key, version }) => [key, version])))
        .digest("hex");
      return {
        cursor,
        identity: source.target,
        files: cursor === source.cursor ? null : files,
        skipped,
      };
    },

    async read(source, file) {
      const response = await send(
        `${objects(source)}/${encodeURIComponent(file.key)}?alt=media&generation=${file.version}`,
        { headers: await authorization(source) },
      );
      if (!response.ok) refuse(response);
      return body(response, maxSourceFile);
    },
  };
}
