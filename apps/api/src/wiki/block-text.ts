import { randomUUID } from "node:crypto";
import { validateBlocks, type Block } from "../editor/blocks.js";
import { IdentityError, id, input } from "../identity/security.js";

// Pages written before the editor keep only the text of each block.
export type StoredBlock = Pick<Block, "id" | "text"> & Partial<Block>;

const longest = 50000;
const most = 300;
const comparisons = 4_000_000;
const invalid = () => new IdentityError(400);
const plain = (block: StoredBlock) =>
  (block.kind ?? "text") === "text" &&
  block.checked === undefined &&
  block.url === undefined;
export const blockText = (blocks: StoredBlock[]) =>
  blocks.map(({ text }) => text).join("\n");

// The longest common sequence of lines, as pairs of positions.
function alignment(before: string[], after: string[]) {
  const width = after.length + 1;
  const best = new Uint32Array((before.length + 1) * width);
  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--)
      best[i * width + j] =
        before[i] === after[j]
          ? best[(i + 1) * width + j + 1]! + 1
          : Math.max(best[(i + 1) * width + j]!, best[i * width + j + 1]!);
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < before.length && j < after.length;)
    if (before[i] === after[j]) pairs.push([i++, j++]);
    else if (best[(i + 1) * width + j]! >= best[i * width + j + 1]!) i++;
    else j++;
  return pairs;
}

// Adjacent text above the block-count ceiling remains one final block.
function limited(blocks: StoredBlock[]) {
  const result = [...blocks];
  while (result.length > most) {
    const last = result.findLastIndex(
      (block, index) => index > 0 && plain(block) && plain(result[index - 1]!),
    );
    if (last < 0) throw invalid();
    const [extra] = result.splice(last, 1);
    const kept = result[last - 1]!;
    result[last - 1] = { ...kept, text: kept.text + "\n" + extra!.text };
  }
  return result;
}

// Gives a flat text back to the blocks it came from. A block whose lines did
// not change stays as it was, and a changed one keeps its identity and kind.
export function reconcileBlocks(
  content: string,
  previous: StoredBlock[],
  budget = { comparisons },
): StoredBlock[] {
  if (previous.length && blockText(previous) === content) return previous;
  if (!content) return previous.filter((block) => !plain(block) && !block.text);
  const before = previous.flatMap(({ text }, owner) =>
    text.split("\n").map((line) => ({ line, owner })),
  );
  const after = content.split("\n");
  const owners = new Array<number | null>(after.length).fill(null);
  let start = 0;
  while (
    start < Math.min(before.length, after.length) &&
    before[start]!.line === after[start]
  )
    owners[start] = before[start++]!.owner;
  let end = 0;
  while (
    end < Math.min(before.length, after.length) - start &&
    before.at(-1 - end)!.line === after.at(-1 - end)
  ) {
    end++;
    owners[after.length - end] = before.at(-end)!.owner;
  }
  const removed = before.slice(start, before.length - end);
  const added = after.slice(start, after.length - end);
  let pairs: [number, number][] = [];
  const cost = removed.length * added.length;
  if (cost <= budget.comparisons) {
    budget.comparisons -= cost;
    pairs = alignment(
      removed.map(({ line }) => line),
      added,
    );
  } else if (removed.some(({ owner }) => !plain(previous[owner]!)))
    throw invalid();
  let [i, j] = [0, 0];
  for (const [nextI, nextJ] of [
    ...pairs,
    [removed.length, added.length] as [number, number],
  ]) {
    // Changed lines replace the ones that were in the same place.
    while (i < nextI && j < nextJ) owners[start + j++] = removed[i++]!.owner;
    // A new line belongs to a block only when it is in the middle of it.
    const above = before[start + nextI - 1]?.owner;
    const inside = i === nextI && above === before[start + nextI]?.owner;
    while (j < nextJ) owners[start + j++] = inside ? (above ?? null) : null;
    if (nextJ < added.length) owners[start + nextJ] = removed[nextI]!.owner;
    [i, j] = [nextI + 1, nextJ + 1];
  }
  const result: StoredBlock[] = [];
  let current: number | null = null;
  let lines: string[] = [];
  const close = () => {
    if (current === null || !lines.length) return;
    const block = previous[current]!;
    const text = lines.join("\n");
    result.push(text === block.text ? block : { ...block, text });
    lines = [];
  };
  for (const [index, line] of after.entries()) {
    const owner = owners[index]!;
    if (owner === null || owner !== current) close();
    current = owner;
    if (owner === null) result.push({ id: randomUUID(), text: line });
    else lines.push(line);
  }
  close();
  return limited(result);
}

// Each edit names the blocks it covers. What no edit names is not touched.
export function applyEdits(
  value: unknown,
  page: { blocks: StoredBlock[]; content: string },
): StoredBlock[] {
  if (!Array.isArray(value) || value.length > most + 1) throw invalid();
  const position = new Map(
    page.blocks.map((block, index) => [block.id, index]),
  );
  const covered = new Set<number>();
  const replacement = new Map<number, StoredBlock[]>();
  let ending: StoredBlock[] | undefined;
  // The limits are for the whole request, not for each edit.
  const budget = { comparisons };
  let size = 0;
  for (const entry of value) {
    const edit = input(entry);
    if (
      typeof edit.text !== "string" ||
      (size += edit.text.length) > longest ||
      edit.text.includes("\0") ||
      !Array.isArray(edit.blocks)
    )
      throw invalid();
    const text = edit.text.replaceAll("\r\n", "\n");
    const places = edit.blocks.map((key: unknown) => position.get(id(key)));
    const first = places[0];
    if (first === undefined) {
      if (places.length || ending) throw invalid();
      ending = reconcileBlocks(text, []);
      continue;
    }
    for (const [offset, place] of places.entries()) {
      if (place !== first + offset || covered.has(place)) throw invalid();
      covered.add(place);
    }
    const blocks = page.blocks.slice(first, first + places.length);
    if (blocks.every(plain))
      replacement.set(first, reconcileBlocks(text, blocks, budget));
    else if (blocks.length === 1)
      replacement.set(first, [{ ...blocks[0]!, text }]);
    else throw invalid();
  }
  // A page without blocks has all its text in the only field there is.
  const kept =
    page.blocks.length || ending
      ? page.blocks
      : reconcileBlocks(page.content, []);
  const result = limited([
    ...kept.flatMap(
      (block, index) =>
        replacement.get(index) ?? (covered.has(index) ? [] : [block]),
    ),
    ...(ending ?? []),
  ]);
  if (blockText(result).length > longest) throw invalid();
  return result;
}

// A client that only knows the text of a block does not take its kind away.
export function parseBlocks(
  value: unknown,
  previous: StoredBlock[] = [],
): StoredBlock[] {
  if (!Array.isArray(value)) throw invalid();
  const known = new Map(previous.map((block) => [block.id, block]));
  return validateBlocks(
    value.map((entry: unknown) => {
      const row = input(entry);
      const prior = row.kind === undefined && known.get(id(row.id));
      return prior ? { ...prior, ...row, kind: prior.kind } : row;
    }),
  );
}
