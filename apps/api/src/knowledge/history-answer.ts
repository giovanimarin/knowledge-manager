import { createHash } from "node:crypto";
import type { EditorStore } from "../editor/store.js";
import { compare, hasTopic, period, type Change } from "./changes.js";
import {
  openDocuments,
  statuses,
  texts,
  versions,
  type Readable,
  type Version,
} from "./history.js";
import type { Evidence } from "./pipeline.js";

// One change offered to the model, which only chooses. The text shown to the
// person is written here from the stored versions.
export type Candidate = {
  title: string;
  text: string;
  before: string | null;
  after: string | null;
};
type Found = Candidate & {
  at: Date;
  page: string;
  by?: string;
  version: Version;
  previous: Version | null;
  change: Change | null;
};

const documentsRead = 4;
const recentDocuments = 8;
const transitions = 5;
const offered = 16;

const quote = (text: string) =>
  "“" + text.replace(/\s*\n\s*/g, " / ").replace(/^#+\s*/, "") + "”";
const wording = ({ before, after }: Change) =>
  before && after
    ? `${quote(before)} passou a ser ${quote(after)}`
    : after
      ? `Foi acrescentado: ${quote(after)}`
      : `Foi retirado: ${quote(before!)}`;

export async function historyAnswer(
  store: EditorStore,
  question: string,
  ports: {
    readable: Readable;
    pages: () => Promise<string[]>;
    retrieve: (pages: string[]) => Promise<Evidence[]>;
    // An indexed excerpt of each current version, which ties the answer to it.
    current: (pages: string[]) => Promise<Evidence[]>;
    revalidate: (entries: Evidence[]) => Promise<boolean>;
    // Null when no model may be used. The search then answers as usual.
    choose: (
      entries: Evidence[],
      candidates: Candidate[],
    ) => Promise<number[] | null>;
  },
) {
  const allowed = await ports.pages();
  if (!allowed.length) return null;
  const topic = hasTopic(question);
  let pages: string[];
  let since: number | null = null;
  if (topic)
    pages = [
      ...new Set((await ports.retrieve(allowed)).map(({ page_id }) => page_id)),
    ].slice(0, documentsRead);
  else {
    const days = period(question);
    if (days) since = Date.now() - days * 86400000;
    const newest = new Map<string, number>();
    for (const entry of await versions(store, allowed))
      if (!entry.withdrawn_at)
        newest.set(entry.page_id, entry.published_at.getTime());
    pages = [...newest]
      .filter(([, at]) => since === null || at >= since)
      .sort((a, b) => b[1] - a[1])
      .slice(0, 40)
      .map(([page]) => page);
  }
  const titles = await openDocuments(store, ports.readable, pages);
  pages = pages.filter((page) => titles.has(page));
  if (!pages.length) return null;
  const history = await versions(store, pages);
  const marks = await statuses(store, ports.readable, pages);
  const found: Found[] = [];
  let read = 0;
  for (const page of pages) {
    const own = history
      .filter(({ page_id }) => page_id === page)
      .slice(0, transitions + 1);
    const status = marks.get(page);
    const title = titles.get(page)!;
    if (status?.state === "replaced" && own[0])
      found.push({
        title,
        text: status.by
          ? `O documento ${quote(title)} foi substituído por ${quote(status.by.title)}`
          : `O documento ${quote(title)} foi marcado como substituído`,
        before: title,
        after: status.by?.title ?? null,
        at: new Date(status.since),
        page,
        ...(status.by ? { by: status.by.id } : {}),
        version: own[0],
        previous: null,
        change: null,
      });
    if (own.length < 2) continue;
    if (!topic && ++read > recentDocuments) break;
    const content = await texts(
      store,
      own.map(({ id }) => id),
    );
    for (let index = 0; index + 1 < own.length; index++) {
      const [version, previous] = [own[index]!, own[index + 1]!];
      const [newer, older] = [
        content.get(version.id),
        content.get(previous.id),
      ];
      if (!newer || !older) continue;
      for (const change of compare(older, newer))
        found.push({
          title,
          text: wording(change),
          before: change.before,
          after: change.after,
          at: version.published_at,
          page,
          version,
          previous,
          change,
        });
    }
  }
  const candidates = found
    .filter(({ at }) => since === null || at.getTime() >= since)
    .sort((a, b) => b.at.getTime() - a.at.getTime())
    .slice(0, offered);
  if (!candidates.length) return null;
  // A replacement named in the answer is also a source: whoever loses access to
  // it no longer opens the answer.
  const used = [
    ...new Set(
      candidates.flatMap(({ page, by }) => (by ? [page, by] : [page])),
    ),
  ];
  // Files quoted from a version that is still current. Each one is checked by
  // itself when the answer is opened again.
  const quoted = new Set(
    candidates.flatMap(({ version, change }) =>
      version.withdrawn_at
        ? []
        : (change?.files.after ?? []).map((file) => version.page_id + file),
    ),
  );
  const indexed = await ports.current(used);
  const anchors = indexed.filter(
    ({ page_id, attachment_id }, index) =>
      indexed.findIndex((other) => other.page_id === page_id) === index ||
      quoted.has(page_id + attachment_id),
  );
  if (
    ![...quoted].every((key) =>
      anchors.some(
        ({ page_id, attachment_id }) => page_id + attachment_id === key,
      ),
    )
  )
    return null;
  const live = await versions(store, used);
  if (
    !used.every((page) =>
      anchors.some(
        ({ page_id, publication_id }) =>
          page_id === page &&
          publication_id === live.find((entry) => entry.page_id === page)?.id,
      ),
    )
  )
    return null;
  const indices = topic
    ? await ports.choose(anchors, candidates)
    : candidates.map((_, index) => index).slice(0, 10);
  if (!indices || !(await ports.revalidate(anchors))) return null;
  const chosen = [...new Set(indices)]
    .sort((a, b) => a - b)
    .flatMap((index) => candidates[index] ?? [])
    .slice(0, 10);
  if (!chosen.length) return null;
  const past = (version: Version, attachment: string | null) => ({
    pageId: version.page_id,
    publicationId: version.id,
    id: createHash("sha256")
      .update("history:" + version.id)
      .digest("hex"),
    attachmentId: attachment,
    past: true,
  });
  // One source for each document and version, cited by all of its changes.
  const cited: { key: string; entry: Found }[] = [];
  const lines = chosen.map((entry) => {
    const key = entry.version.id + (entry.change ? "" : ":replaced");
    let position = cited.findIndex((source) => source.key === key);
    if (position < 0) position = cited.push({ key, entry }) - 1;
    return {
      text: entry.text,
      citation: position + 1,
      at: entry.at.toISOString(),
    };
  });
  return {
    state: "history",
    answer: lines,
    citations: cited.map(({ entry }) => {
      const { version, previous, change, page } = entry;
      const anchor = anchors.find(({ page_id }) => page_id === page)!;
      const attachmentId = change
        ? (change.files.after[0] ?? change.files.before[0] ?? null)
        : anchor.attachment_id;
      return {
        ...past(version, attachmentId),
        revision: version.revision,
        publishedAt: version.published_at,
        section: [entry.title, ...(change?.section ?? [])],
        excerpt: chosen
          .filter(
            (other) => other.version === version && !other.change === !change,
          )
          // The name of a replacement belongs to another document.
          .map(({ after, before, title }) =>
            change ? (after ?? before) : title,
          )
          .join("\n"),
        ...(previous
          ? {
              previous: {
                id: previous.id,
                revision: previous.revision,
                publishedAt: previous.published_at,
              },
            }
          : {}),
        href: `/v1/knowledge/documents/${page}`,
      };
    }),
    sources: [
      ...anchors.map((anchor) => ({
        pageId: anchor.page_id,
        publicationId: anchor.publication_id,
        id: anchor.id,
        attachmentId: anchor.attachment_id,
      })),
      // Both sides of every change offered to the model, chosen or not.
      ...candidates.flatMap(({ version, previous, change }) =>
        (
          [
            [version, change?.files.after],
            [previous, change?.files.before],
          ] as const
        ).flatMap(([entry, files]) =>
          entry?.withdrawn_at
            ? (files?.length ? files : [null]).map((file) => past(entry, file))
            : [],
        ),
      ),
    ].filter(
      (source, index, all) =>
        all.findIndex(
          (other) =>
            other.publicationId === source.publicationId &&
            other.id === source.id &&
            other.attachmentId === source.attachmentId,
        ) === index,
    ),
  };
}
