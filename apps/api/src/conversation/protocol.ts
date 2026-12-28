import type { Status } from "../knowledge/history.js";

export type Citation = {
  href: string;
  pageId: string;
  publicationId: string;
  id: string;
  excerpt: string;
  section: string[];
  quotes?: string[];
  attachmentId?: string | null;
  past?: boolean;
  // Filled when the answer is opened, never stored.
  changed?: boolean;
  status?: Status;
  // Whether the reader may say which document is the current one.
  mayMark?: boolean;
  // Where a document that is not a wiki page came from.
  origin?: { provider: string; title: string; url: string | null };
};
export type Answer = {
  state: string;
  answer: {
    text: string;
    citation: number;
    conflict?: boolean;
    // When a change happened, in an answer about history.
    at?: string;
  }[];
  citations: Citation[];
  // Filled when the answer is opened: some source read has a newer version.
  changed?: boolean;
  // Server only: everything the model read, cited or not.
  sources?: {
    pageId: string;
    publicationId: string;
    id: string;
    attachmentId?: string | null;
    past?: boolean;
  }[];
};

export const visibleAnswer = ({
  state,
  answer,
  citations,
  changed,
}: Answer) => ({
  state,
  answer,
  citations,
  ...(changed ? { changed } : {}),
});

// Answers stored before the full record existed only list what they cited.
export const answerSources = (result: Answer) =>
  result.sources ?? result.citations;

export type TurnState =
  "queued" | "running" | "completed" | "cancelled" | "error";

export function turnEvents(
  turnId: string,
  state: TurnState,
  result: Answer | null,
) {
  const events: { seq: number; turnId: string; type: string; data: unknown }[] =
    [{ seq: 1, turnId, type: "processing", data: {} }];
  const append = (type: string, data: unknown) =>
    events.push({ seq: events.length + 1, turnId, type, data });
  if (state === "completed" && result) {
    if (result.state === "general") append("general", {});
    for (const delta of result.answer) append("delta", delta);
    for (const [index, citation] of result.citations.entries())
      append("citation", { ...citation, number: index + 1 });
    if (result.state === "partial") append("partial", {});
    append("completed", {
      state: result.state,
      ...(result.changed ? { changed: true } : {}),
    });
  } else if (state === "error" || state === "cancelled") {
    append(state, {});
  }
  return events;
}
