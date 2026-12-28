// Compares two published texts and recognizes questions about what changed.
// Everything here is plain computation: dates and quotes never come from a model.

export type Part = {
  section: string[];
  content: string;
  attachment_id: string | null;
};
export type Change = {
  section: string[];
  before: string | null;
  after: string | null;
  // Every file that each side quotes.
  files: { before: string[]; after: string[] };
};
type Unit = {
  text: string;
  key: string;
  section: string[];
  attachmentId: string | null;
};

const longest = 600;

function units(parts: Part[]): Unit[] {
  return parts.flatMap(({ section, content, attachment_id }) =>
    content
      .normalize("NFC")
      .split(/\r?\n|(?<=[.!?;])\s+(?=[\p{Lu}\d"“(])/u)
      .map((text) => text.trim())
      .filter((text) => /[\p{L}\p{N}]/u.test(text))
      .map((text) => ({
        text,
        key: text.replace(/\s+/g, " "),
        section,
        attachmentId: attachment_id,
      })),
  );
}

// Pairs of equal lines, in order, between two texts.
function common(before: Unit[], after: Unit[]) {
  const rows = before.length;
  const columns = after.length;
  const width = columns + 1;
  const lengths = new Uint32Array((rows + 1) * width);
  for (let i = rows - 1; i >= 0; i--)
    for (let j = columns - 1; j >= 0; j--)
      lengths[i * width + j] =
        before[i]!.key === after[j]!.key
          ? lengths[(i + 1) * width + j + 1]! + 1
          : Math.max(
              lengths[(i + 1) * width + j]!,
              lengths[i * width + j + 1]!,
            );
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < rows && j < columns;)
    if (before[i]!.key === after[j]!.key) pairs.push([i++, j++]);
    else if (lengths[(i + 1) * width + j]! >= lengths[i * width + j + 1]!) i++;
    else j++;
  return pairs;
}

const shown = (entries: Unit[]) => {
  if (!entries.length) return null;
  const text = entries.map(({ text }) => text).join("\n");
  const symbols = Array.from(text);
  return symbols.length > longest
    ? symbols.slice(0, longest).join("") + "…"
    : text;
};

const filesOf = (entries: Unit[]) => [
  ...new Set(
    entries.flatMap(({ attachmentId }) => (attachmentId ? [attachmentId] : [])),
  ),
];

const wordsOf = ({ key }: Unit) =>
  new Set(key.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);

// Neighboring lines may have changed separately. Each one is shown next to the
// line it came from, recognized by the words both have. The rest stays together.
function matched(removed: Unit[], added: Unit[]): [Unit[], Unit[]][] {
  if (!removed.length || !added.length || removed.length * added.length > 10000)
    return removed.length || added.length ? [[removed, added]] : [];
  const later = added.map(wordsOf);
  const result: [Unit[], Unit[]][] = [];
  let from = 0;
  let waiting: Unit[] = [];
  const flush = (until: number) => {
    const fresh = added.slice(from, until);
    if (waiting.length || fresh.length) result.push([waiting, fresh]);
    waiting = [];
  };
  for (const entry of removed) {
    const own = wordsOf(entry);
    let best = -1;
    let score = 0.5;
    for (let index = from; index < added.length; index++) {
      const shared = [...own].filter((word) => later[index]!.has(word)).length;
      const likeness = (2 * shared) / (own.size + later[index]!.size);
      if (likeness >= score && (best < 0 || likeness > score))
        [best, score] = [index, likeness];
    }
    if (best < 0) waiting.push(entry);
    else {
      flush(best);
      result.push([[entry], [added[best]!]]);
      from = best + 1;
    }
  }
  flush(added.length);
  return result;
}

export function compare(older: Part[], newer: Part[]): Change[] {
  let before = units(older);
  let after = units(newer);
  let start = 0;
  while (
    start < before.length &&
    start < after.length &&
    before[start]!.key === after[start]!.key
  )
    start++;
  let end = 0;
  while (
    end < before.length - start &&
    end < after.length - start &&
    before.at(-1 - end)!.key === after.at(-1 - end)!.key
  )
    end++;
  before = before.slice(start, before.length - end);
  after = after.slice(start, after.length - end);
  let pairs: [number, number][];
  if (before.length * after.length <= 4_000_000) pairs = common(before, after);
  else {
    // Very long rewrites are compared by the lines that exist on both sides.
    const kept = new Set(after.map(({ key }) => key));
    const known = new Set(before.map(({ key }) => key));
    before = before.filter(({ key }) => !kept.has(key));
    after = after.filter(({ key }) => !known.has(key));
    pairs = [];
  }
  // A line that only moved is not a change.
  const paired = [new Set<number>(), new Set<number>()] as const;
  for (const [i, j] of pairs) {
    paired[0].add(i);
    paired[1].add(j);
  }
  const loose = new Map<string, number>();
  after.forEach(({ key }, index) => {
    if (!paired[1].has(index)) loose.set(key, (loose.get(key) ?? 0) + 1);
  });
  const moved = new Map<string, number>();
  before.forEach(({ key }, index) => {
    const left = loose.get(key) ?? 0;
    if (paired[0].has(index) || !left) return;
    loose.set(key, left - 1);
    moved.set(key, (moved.get(key) ?? 0) + 1);
  });
  const still = (entries: Unit[], left: Map<string, number>) =>
    entries.filter(({ key }) => {
      const count = left.get(key) ?? 0;
      if (count) left.set(key, count - 1);
      return !count;
    });
  const gone = new Map(moved);
  const come = new Map(moved);
  const changes: Change[] = [];
  let [i, j] = [0, 0];
  for (const [nextBefore, nextAfter] of [
    ...pairs,
    [before.length, after.length] as [number, number],
  ]) {
    const removed = still(before.slice(i, nextBefore), gone);
    const added = still(after.slice(j, nextAfter), come);
    for (const [older, newer] of matched(removed, added)) {
      const place = newer[0] ?? older[0]!;
      changes.push({
        section: place.section,
        before: shown(older),
        after: shown(newer),
        files: { before: filesOf(older), after: filesOf(newer) },
      });
    }
    [i, j] = [nextBefore + 1, nextAfter + 1];
  }
  return changes;
}

const asked = [
  /\b(mud(ou|aram)|alter(ou|aram)|foi alterad[oa]|foram alterad[oa]s|foi atualizad[oa]|foram atualizad[oa]s)\b/,
  /\bqua(l|is) (foi|foram|e|sao)?\s*(a|as)?\s*(ultimas? )?(mudancas?|alteracao|alteracoes|atualizacao|atualizacoes)( recentes| mais recentes)? (d|n|em|desde|que|foi|foram|feitas?|\?|$)/,
  /\b(houve|teve|tiveram) (alguma |algumas )?(mudancas?|alteracao|alteracoes|atualizacao|atualizacoes)\b/,
  /\b(historico de (mudancas|alteracoes|versoes)|versao anterior|como era antes|o que ha de novo)\b/,
  /\bwhat('s| has| have)? (is )?(changed|new)\b|\bwhen did .* change\b/,
];

const folded = (text: string) =>
  text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();

export const asksForChanges = (question: string) =>
  asked.some((pattern) => pattern.test(folded(question).trim()));

const empty = new Set(
  `a as o os um uma e ou de do da dos das no na nos nas em por para pra com que qual quais quando como onde foi foram
  e sao mudou mudaram mudanca mudancas alterou alteraram alterado alterada alterados alteradas alteracao alteracoes
  atualizado atualizada atualizados atualizadas atualizacao atualizacoes historico versao versoes anterior antes era
  ha houve teve tiveram alguma algumas algo coisa novo nova novos recente recentes recentemente ultima ultimas ultimo
  ultimos feita feitas aqui desde ate se me diga mostre hoje ontem semana mes dia dias esta este nesta neste essa esse
  nessa nesse passada passado documento documentos base conhecimento what has have changed change new when did the is s
  in this week month today and`.split(/\s+/),
);

// False when the question names no subject, as in "o que mudou esta semana?".
export const hasTopic = (question: string) =>
  (folded(question).match(/[\p{L}\p{N}]+/gu) ?? []).some(
    (word) => !empty.has(word),
  );

// The period named in a question without subject, in days.
export function period(question: string) {
  const text = folded(question);
  if (/\b(hoje|today)\b/.test(text)) return 1;
  if (/\bontem\b/.test(text)) return 2;
  if (/\b(semana|week)\b/.test(text)) return 7;
  if (/\b(mes|month)\b/.test(text)) return 31;
  return null;
}
