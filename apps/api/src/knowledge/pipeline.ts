import { literal } from "./grounding.js";
import type { Selection } from "./model.js";

export type Evidence = {
  id: string;
  page_id: string;
  publication_id: string;
  revision: number;
  block_id: string;
  ordinal: number;
  digest: string;
  content: string;
  heading: string[];
  attachment_id: string | null;
  start_offset: number;
  end_offset: number;
  published_at: string;
  lexical_rank: number | null;
  vector_rank: number | null;
  similarity: number;
};

const terms = (text: string) =>
  text
    .toLowerCase()
    .normalize("NFC")
    .match(/[\p{L}\p{N}]+/gu) ?? [];

export function rerank(query: string, evidence: Evidence[], budget = 4800) {
  const words = new Set(terms(query));
  const ranked = evidence
    .map((entry) => {
      const matches = new Set(
        terms(entry.content).filter((term) => words.has(term)),
      );
      const coverage = matches.size / Math.max(1, words.size);
      const lexical = entry.lexical_rank ? 1 / (60 + entry.lexical_rank) : 0;
      const vector = entry.vector_rank ? 1 / (60 + entry.vector_rank) : 0;
      return { entry, score: lexical + vector + coverage / 32 };
    })
    .sort((a, b) => b.score - a.score);
  const results: Evidence[] = [];
  const digests = new Set<string>();
  for (const { entry } of ranked) {
    if (digests.has(entry.digest)) continue;
    // UTF-8 bytes bound the text budget without depending on a provider tokenizer.
    const bytes = Buffer.byteLength(JSON.stringify(entry));
    if (bytes > budget) continue;
    budget -= bytes;
    digests.add(entry.digest);
    results.push(entry);
    if (results.length === 10) break;
  }
  return results;
}

export function citation(entry: Evidence) {
  return {
    id: entry.id,
    pageId: entry.page_id,
    publicationId: entry.publication_id,
    revision: entry.revision,
    blockId: entry.block_id,
    attachmentId: entry.attachment_id,
    section: entry.heading,
    excerpt: entry.content,
    start: entry.start_offset,
    end: entry.end_offset,
    publishedAt: entry.published_at,
    href:
      "/v1/knowledge/citations/" +
      entry.page_id +
      "/" +
      entry.publication_id +
      "/" +
      entry.id,
  };
}

export async function authorizedPipeline(
  question: string,
  ports: {
    authorizedPages: () => Promise<string[]>;
    retrieve: (pages: string[]) => Promise<Evidence[]>;
    revalidate: (evidence: Evidence[]) => Promise<boolean>;
    generate: (evidence: Evidence[]) => Promise<Selection>;
    expand?: (evidence: Evidence[]) => Promise<Evidence[]>;
    budget?: number;
  },
) {
  const abstention = { state: "abstained", answer: [], citations: [] };
  const pages = await ports.authorizedPages();
  if (!pages.length) return abstention;
  const retrieved = await ports.retrieve(pages);
  if (!retrieved.length || !(await ports.revalidate(retrieved)))
    return abstention;
  const ranked = rerank(
    question,
    retrieved,
    ports.budget ?? (ports.expand ? 3600 : 4800),
  );
  if (!ranked.length || !(await ports.revalidate(ranked))) return abstention;
  const context = ports.expand ? await ports.expand(ranked) : ranked;
  if (!context.length || (ports.expand && !(await ports.revalidate(context))))
    return abstention;
  const selection = await ports.generate(context);
  if (!(await ports.revalidate(context))) return abstention;
  // Everything the model read is kept, so losing access to any of it hides
  // the stored answer, not only the excerpts it cited.
  const sources = context.map(
    ({ page_id, publication_id, id, attachment_id }) => ({
      pageId: page_id,
      publicationId: publication_id,
      id,
      attachmentId: attachment_id,
    }),
  );
  const record = {
    sources,
    ...(selection.usage ? { usage: selection.usage } : {}),
  };
  if (selection.disposition === "abstained")
    return { ...abstention, ...record };
  if (selection.statements || selection.disposition === "answered") {
    const statements = selection.statements ?? [];
    const disputed = new Set(
      statements.flatMap(({ conflict, index }) =>
        conflict ? [context[index]?.page_id] : [],
      ),
    );
    if (
      !statements.length ||
      !statements.every((statement) => literal(statement, context))
    )
      return abstention;
    const cited = [...new Set(statements.map(({ index }) => index))];
    return {
      state: disputed.size > 1 ? "contradiction" : "answered",
      answer: statements.map(({ text, index, conflict }) => ({
        text,
        citation: cited.indexOf(index) + 1,
        ...(conflict && disputed.size > 1 ? { conflict } : {}),
      })),
      citations: cited.map((index) => ({
        ...citation(context[index]!),
        quotes: statements
          .filter((statement) => statement.index === index)
          .map(({ quote }) => quote),
      })),
      ...record,
    };
  }
  const selected = [];
  for (const index of [...new Set(selection.indices)]) {
    const entry = context[index];
    if (!entry || !Number.isInteger(index) || index < 0) return abstention;
    selected.push(citation(entry));
  }
  if (
    !selected.length ||
    (selection.disposition === "contradiction" &&
      new Set(selected.map((source) => source.publicationId)).size < 2)
  )
    return abstention;
  return {
    state: selection.disposition,
    answer: selected.map(({ excerpt }, index) => ({
      text: excerpt,
      citation: index + 1,
    })),
    citations: selected,
    ...record,
  };
}
