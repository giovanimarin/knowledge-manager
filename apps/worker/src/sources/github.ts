import { createHash } from "node:crypto";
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

const sha = /^[0-9a-f]{40}$/;
const encoded = (path: string) =>
  path.split("/").map(encodeURIComponent).join("/");

function refuse(response: Response): never {
  const { status, headers } = response;
  void response.body?.cancel();
  const wait = Number(headers.get("retry-after"));
  if (
    status === 429 ||
    (status === 403 &&
      (headers.get("x-ratelimit-remaining") === "0" || wait > 0))
  ) {
    const reset = Number(headers.get("x-ratelimit-reset")) * 1000 - Date.now();
    throw new SourceProblem(
      "rate_limited",
      false,
      Math.min(3600000, Math.max(60000, wait * 1000 || reset || 0)),
    );
  }
  if (status === 401) throw new SourceProblem("key_rejected", true);
  if (status === 403 || status === 404)
    throw new SourceProblem("not_found", true);
  if (status >= 300 && status < 400) throw new SourceProblem("moved", true);
  throw new SourceProblem("unavailable");
}

// GitHub itself refuses files above this size, so they fit in memory.
const maxBlob = 100 * 1024 * 1024;

export function github(request?: Fetch): Provider {
  const send = gateway(request);
  const get = async (
    source: Connected,
    path: string,
    accept = "application/vnd.github+json",
  ) =>
    send(path, {
      headers: {
        Accept: accept,
        ...(source.credential
          ? { Authorization: "Bearer " + source.credential }
          : {}),
      },
    });

  return {
    async list(source) {
      const prefix = "/github/repos/" + encoded(source.target);
      const found = await get(source, prefix);
      if (!found.ok) refuse(found);
      const repository = await json(found);
      const identity = String(repository.id);
      // Another repository under the same name is not the approved one.
      if (source.native_cursor && source.native_cursor !== identity)
        throw new SourceProblem("replaced", true);
      const branch = source.branch ?? repository.default_branch;
      if (typeof branch !== "string") throw new SourceProblem("unavailable");
      const head = await get(
        source,
        prefix + "/commits/" + encodeURIComponent(branch),
        "application/vnd.github.sha",
      );
      if (head.status === 409)
        // A repository without commits.
        return { cursor: "", identity, files: [], skipped: 0 };
      if (head.status === 404 || head.status === 422)
        throw new SourceProblem("branch_missing", true);
      if (!head.ok) refuse(head);
      const commit = (await body(head, 100)).toString("utf8").trim();
      if (!sha.test(commit)) throw new SourceProblem("unavailable");
      if (commit === source.cursor)
        return { cursor: commit, identity, files: null, skipped: 0 };
      const listed = await get(
        source,
        prefix + "/git/trees/" + commit + "?recursive=1",
      );
      if (!listed.ok) refuse(listed);
      const { tree, truncated } = await json(listed);
      if (!Array.isArray(tree)) throw new SourceProblem("unavailable");
      // A partial list would look like removed files.
      if (truncated !== false) throw new SourceProblem("too_many_files", true);
      const files = [];
      let skipped = 0;
      for (const entry of tree as Record<string, unknown>[]) {
        const { path, type, mode, sha: version, size } = entry;
        if (type !== "blob" || typeof path !== "string") continue;
        if (source.folder && !path.startsWith(source.folder + "/")) continue;
        if (
          (mode !== "100644" && mode !== "100755") ||
          typeof version !== "string" ||
          !sha.test(version) ||
          !wanted(path, Number(size), source.folder)
        ) {
          skipped++;
          continue;
        }
        files.push({
          key: path,
          version,
          url: `https://github.com/${encoded(source.target)}/blob/${commit}/${encoded(path)}`,
        });
      }
      if (files.length > maxFiles)
        throw new SourceProblem("too_many_files", true);
      return { cursor: commit, identity, files, skipped };
    },

    async read(source, file) {
      let bytes: Buffer;
      if (source.credential) {
        const response = await get(
          source,
          `/github/repos/${encoded(source.target)}/git/blobs/${file.version}`,
          "application/vnd.github.raw+json",
        );
        if (!response.ok) refuse(response);
        bytes = await body(response, maxBlob);
      } else {
        // Public files do not consume the small quota of anonymous readers.
        const path = file.url?.split("/blob/")[1];
        const response = await get(
          source,
          `/github-raw/${encoded(source.target)}/${path}`,
          "*/*",
        );
        if (!response.ok) refuse(response);
        bytes = await body(response, maxBlob);
      }
      const digest = createHash("sha1")
        .update(`blob ${bytes.length}\0`)
        .update(bytes)
        .digest("hex");
      if (digest !== file.version) throw new SourceProblem("unavailable");
      return [bytes];
    },
  };
}
