import type { Evidence } from "./pipeline.js";

export type Statement = {
  text: string;
  index: number;
  quote: string;
  // Another document says something else about the same thing.
  conflict?: boolean;
};

const words: Record<string, string> = {
  zero: "0",
  dois: "2",
  duas: "2",
  três: "3",
  quatro: "4",
  cinco: "5",
  seis: "6",
  sete: "7",
  oito: "8",
  nove: "9",
  dez: "10",
  onze: "11",
  doze: "12",
  treze: "13",
  quatorze: "14",
  catorze: "14",
  quinze: "15",
  dezesseis: "16",
  dezessete: "17",
  dezoito: "18",
  dezenove: "19",
  vinte: "20",
  trinta: "30",
  quarenta: "40",
  cinquenta: "50",
  sessenta: "60",
  noventa: "90",
  cem: "100",
  mil: "1000",
  two: "2",
  three: "3",
  four: "4",
  five: "5",
  six: "6",
  seven: "7",
  eight: "8",
  nine: "9",
  ten: "10",
  eleven: "11",
  twelve: "12",
  fifteen: "15",
  twenty: "20",
  thirty: "30",
  sixty: "60",
  ninety: "90",
  hundred: "100",
  thousand: "1000",
};

// Only presentation differs between the excerpt and a literal quote.
export function plain(text: string) {
  return text
    .normalize("NFC")
    .replace(/[“”«»]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/\[([^\]]*)\]\([^)\s]*\)/g, "$1")
    .replace(/[*`|]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}

export function numbers(text: string) {
  const found = new Set<string>();
  const value = plain(text);
  for (const [token] of value.matchAll(/\d+(?:[.,:]\d+)*/g))
    found.add(
      /^\d{1,3}(\.\d{3})+$/.test(token)
        ? token.replaceAll(".", "")
        : token.replace(",", "."),
    );
  for (const [token] of value.matchAll(/\p{L}+/gu))
    if (Object.hasOwn(words, token)) found.add(words[token]!);
  return found;
}

export function literal(statement: Statement, evidence: Evidence[]) {
  const source = evidence[statement.index];
  if (!source || !Number.isInteger(statement.index)) return false;
  const quote = plain(statement.quote).replace(/^["']|["'.…]+$/g, "");
  if (quote.length < 8 || !plain(source.content).includes(quote)) return false;
  // "um", "uma" and "a" are articles, so the quote may support 1 with either form.
  const present = numbers(statement.quote);
  if (/(^|\s)(um|uma|one|an?)(\s|$)/.test(plain(statement.quote)))
    present.add("1");
  return [...numbers(statement.text)].every((number) => present.has(number));
}

// Search splits long blocks, sometimes in the middle of a sentence. The review
// reads the excerpt joined with the neighbors that were also retrieved.
export function passage(source: Evidence, evidence: Evidence[]) {
  const parts = evidence
    .filter(
      (entry) =>
        entry.page_id === source.page_id &&
        entry.publication_id === source.publication_id &&
        entry.block_id === source.block_id &&
        entry.attachment_id === source.attachment_id,
    )
    .sort((a, b) => a.start_offset - b.start_offset);
  let text = Array.from(source.content);
  let { start_offset: start, end_offset: end } = source;
  for (const part of parts)
    if (part.start_offset <= end && part.end_offset > end) {
      text = text.concat(
        Array.from(part.content).slice(end - part.start_offset),
      );
      end = part.end_offset;
    }
  for (const part of parts.reverse())
    if (part.end_offset >= start && part.start_offset < start) {
      text = Array.from(part.content)
        .slice(0, start - part.start_offset)
        .concat(text);
      start = part.start_offset;
    }
  return text.join("");
}
