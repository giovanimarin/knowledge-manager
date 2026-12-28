import { createHash } from "node:crypto";
import { maxSourceFile, sourceFileType } from "@km/foundation";
import { googleAuthorization } from "./google.js";
import {
  body,
  gateway,
  json,
  maxFiles,
  SourceProblem,
  wanted,
  type Fetch,
  type Provider,
} from "./provider.js";

const folderType = "application/vnd.google-apps.folder";
// Google documents have no file of their own. The export keeps the headings,
// which is where a Meet transcript stores the time of each part.
const exported = new Map([
  ["application/vnd.google-apps.document", "docx"],
  ["application/vnd.google-apps.spreadsheet", "xlsx"],
  ["application/vnd.google-apps.presentation", "pptx"],
]);
const maxFolders = 200;
const identifier = /^[A-Za-z0-9_-]{10,100}$/;

async function refuse(response: Response): Promise<never> {
  const { status } = response;
  if (status === 401) {
    void response.body?.cancel();
    throw new SourceProblem("key_rejected", true);
  }
  if (status === 429) {
    void response.body?.cancel();
    throw new SourceProblem("rate_limited", false, 300000);
  }
  if (status === 403) {
    // The same status means too many requests and lack of permission.
    const { error } = await json(response, 65536).catch(
      (): Record<string, unknown> => ({}),
    );
    const errors = (error as { errors?: unknown } | undefined)?.errors;
    const reason = Array.isArray(errors)
      ? (errors[0] as { reason?: unknown } | undefined)?.reason
      : undefined;
    if (
      reason === "rateLimitExceeded" ||
      reason === "userRateLimitExceeded" ||
      reason === "dailyLimitExceeded"
    )
      throw new SourceProblem("rate_limited", false, 300000);
    if (reason === "exportSizeLimitExceeded")
      throw new SourceProblem("too_large");
    if (reason === "accessNotConfigured")
      throw new SourceProblem("api_disabled", true);
    throw new SourceProblem("not_found", true);
  }
  void response.body?.cancel();
  if (status === 404) throw new SourceProblem("not_found", true);
  throw new SourceProblem("unavailable");
}

const plain = (name: string) =>
  [...name]
    .map((char) => (char === "/" || char.charCodeAt(0) < 32 ? "-" : char))
    .join("")
    .trim();

export function drive(request?: Fetch): Provider {
  const send = gateway(request);
  const authorization = googleAuthorization(
    send,
    "https://www.googleapis.com/auth/drive.readonly",
  );
  const files = "/drive/drive/v3/files";

  return {
    async list(source) {
      const headers = await authorization(source);
      // A folder out of reach lists as empty, so it is checked by itself first.
      const root = await send(
        `${files}/${source.target}?${new URLSearchParams({ fields: "name,mimeType,trashed", supportsAllDrives: "true" })}`,
        { headers },
      );
      if (!root.ok) await refuse(root);
      const { name: title, mimeType, trashed } = await json(root, 65536);
      if (mimeType !== folderType || trashed === true)
        throw new SourceProblem("not_found", true);

      const found: { id: string; name: string; version: string }[] = [];
      let skipped = 0;
      const folders = [{ id: source.target, path: "" }];
      const seen = new Set([source.target]);
      for (let index = 0; index < folders.length; index++) {
        const folder = folders[index]!;
        let next: string | null = null;
        for (let page = 0; ; page++) {
          const query = new URLSearchParams({
            q: `'${folder.id}' in parents and trashed = false`,
            fields:
              "nextPageToken,incompleteSearch,files(id,name,mimeType,size,modifiedTime,capabilities(canDownload))",
            pageSize: "1000",
            supportsAllDrives: "true",
            includeItemsFromAllDrives: "true",
            ...(next ? { pageToken: next } : {}),
          });
          const response = await send(files + "?" + query, { headers });
          if (!response.ok) await refuse(response);
          const listing = await json(response);
          // A partial answer must not look like files that were removed.
          if (
            !Array.isArray(listing.files) ||
            listing.incompleteSearch === true
          )
            throw new SourceProblem("unavailable");
          for (const item of listing.files as Record<string, unknown>[]) {
            const { id, name, mimeType: type, size, modifiedTime } = item;
            if (
              typeof id !== "string" ||
              !identifier.test(id) ||
              typeof name !== "string" ||
              typeof type !== "string"
            )
              throw new SourceProblem("unavailable");
            const path = folder.path + (plain(name) || id);
            if (type === folderType) {
              if (seen.has(id)) continue;
              seen.add(id);
              folders.push({ id, path: path + "/" });
              if (folders.length > maxFolders)
                throw new SourceProblem("too_many_files", true);
              continue;
            }
            const extension = exported.get(type);
            const key = extension ? path + "." + extension : path;
            const time = Date.parse(String(modifiedTime));
            const allowed = item.capabilities as
              { canDownload?: unknown } | undefined;
            if (
              !Number.isFinite(time) ||
              allowed?.canDownload === false ||
              !wanted(key, extension ? 1 : Number(size), null)
            ) {
              skipped++;
              continue;
            }
            found.push({
              id,
              name: key,
              version: [id, time, extension ?? "file"].join(":"),
            });
          }
          if (found.length > maxFiles || page >= 20)
            throw new SourceProblem("too_many_files", true);
          if (listing.nextPageToken === undefined) break;
          if (typeof listing.nextPageToken !== "string")
            throw new SourceProblem("unavailable");
          next = listing.nextPageToken;
        }
      }
      // Names repeat and change in the Drive. The identifier does not, so rules
      // on a document stay with its file.
      found.sort((a, b) => (a.id < b.id ? -1 : 1));
      const listed = found.map(({ id, name, version }) => ({
        key: id,
        name,
        version,
        url: "https://drive.google.com/open?id=" + id,
      }));
      const cursor = createHash("sha256")
        .update(
          JSON.stringify(
            listed.map(({ key, name, version }) => [key, name, version]),
          ),
        )
        .digest("hex");
      return {
        cursor,
        identity: source.target,
        ...(typeof title === "string" && title.trim()
          ? { title: plain(title).slice(0, 160) }
          : {}),
        files: cursor === source.cursor ? null : listed,
        skipped,
      };
    },

    async read(source, file) {
      const [id = "", , kind = ""] = file.version.split(":");
      if (!identifier.test(id)) throw new SourceProblem("unavailable");
      const type = kind === "file" ? null : sourceFileType("a." + kind);
      const response = await send(
        type
          ? `${files}/${id}/export?${new URLSearchParams({ mimeType: type })}`
          : `${files}/${id}?alt=media&supportsAllDrives=true`,
        { headers: await authorization(source) },
      );
      // Access to the folder is checked by the listing. One file that refuses
      // must not hide the others.
      if (!response.ok)
        await refuse(response).catch((error: unknown) => {
          throw error instanceof SourceProblem && error.code === "not_found"
            ? new SourceProblem("unavailable")
            : error;
        });
      return body(response, maxSourceFile);
    },
  };
}
