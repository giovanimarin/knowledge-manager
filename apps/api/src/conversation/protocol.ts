export type Citation = {
  href: string;
  pageId: string;
  publicationId: string;
  id: string;
  excerpt: string;
  section: string[];
};
export type Answer = {
  state: string;
  answer: { text: string; citation: number }[];
  citations: Citation[];
};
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
    append("completed", { state: result.state });
  } else if (state === "error" || state === "cancelled") {
    append(state, {});
  }
  return events;
}
