import { createHash } from "node:crypto";

export type Block = {
  id: string;
  kind?: string;
  text: string;
  // Where each page, section or moment starts. A section also starts a segment.
  marks?: { at: number; label: string[]; section?: boolean }[];
};
export const checksum = (value: string) =>
  createHash("sha256").update(value).digest("hex");

// Names everything a segment covers, so a citation never points to one page
// when the sentence is on another.
function covered(first: string[], last: string[]) {
  if (first.join("\n") === last.join("\n")) return first;
  const [from, to] = [first[0] ?? "", last[0] ?? ""];
  if (/^Página \d+$/.test(from) && /^Página \d+$/.test(to))
    return [`Páginas ${from.slice(7)} a ${to.slice(7)}`];
  if (/^[\d:]+$/.test(from) && /^[\d:]+$/.test(to)) return [`${from} a ${to}`];
  const common = first.findIndex((label, index) => label !== last[index]);
  return common < 0 ? first : first.slice(0, common);
}

export function segments(
  title: string,
  blocks: Block[],
  width = 720,
  overlap = 96,
  // Where the text starts, when it is a slice of a larger one.
  base = 0,
) {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(overlap) ||
    width < 32 ||
    overlap < 0 ||
    overlap >= width
  )
    throw new Error("Invalid segmentation options");
  const output = [];
  let headings = [title.normalize("NFC")];
  for (const block of blocks) {
    const text = block.text
      .normalize("NFC")
      .replaceAll("\r\n", "\n")
      .replaceAll("\r", "\n");
    const kind = block.kind ?? "text";
    if (kind === "heading") headings = [title.normalize("NFC"), text.trim()];
    const symbols = Array.from(text);
    let mark = -1;
    let start = 0;
    const marks = block.marks ?? [];
    while (start < symbols.length) {
      let end = Math.min(symbols.length, start + width);
      if (end < symbols.length) {
        const minimum = start + Math.max(Math.floor(width / 2), overlap + 1);
        for (let i = end - 1; i >= minimum; i--) {
          if (
            symbols[i] === "\n" ||
            (kind !== "table" && kind !== "code" && symbols[i] === " ")
          ) {
            end = i + 1;
            break;
          }
        }
      }
      while (mark + 1 < marks.length && marks[mark + 1]!.at <= start) mark++;
      const inside = marks
        .slice(mark + 1)
        .findLast(
          ({ at, section }) =>
            section && at < end && at - start >= Math.floor(width / 4),
        );
      if (inside) end = inside.at;
      const content = symbols.slice(start, end).join("");
      const last = marks.findLast(({ at }) => at < end);
      if (content.trim())
        output.push({
          id: checksum(block.id + ":" + (base + start)),
          blockId: block.id,
          content,
          kind,
          digest: checksum(content),
          heading: last
            ? [
                title.normalize("NFC"),
                ...covered(marks[mark]?.label ?? [], last.label),
              ]
            : headings,
          start: base + start,
          end: base + end,
          ordinal: output.length,
        });
      if (end === symbols.length) break;
      start = inside ? end : end - overlap;
    }
  }
  return output;
}

export { embed } from "@km/foundation";
