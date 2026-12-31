import { useState } from "react";
import { blockKinds, type Block } from "./block-view";

type Page = {
  title: string;
  content: string;
  tags: string[];
  blocks: Block[];
};
type Field = { key: string; label: string; blocks: string[]; text: string };
type Draft = { label: string; from: string; text: string };

const plain = (block: Block) =>
  (block.kind ?? "text") === "text" &&
  block.url === undefined &&
  block.checked === undefined;

// Plain text is edited together. Tables, diagrams and the rest have a field
// each, so that changing one never touches another.
function contentFields(page: Page) {
  const fields: Field[] = [];
  let texts = 0;
  const text = (blocks: string[], value: string) => {
    texts++;
    fields.push({
      key: blocks[0] ?? "end",
      label: texts === 1 ? "Conteúdo" : "Conteúdo, parte " + texts,
      blocks,
      text: value,
    });
  };
  if (!page.blocks.length) text([], page.content);
  let run: Block[] = [];
  const close = () => {
    if (run.length)
      text(
        run.map(({ id }) => id),
        run.map((block) => block.text).join("\n"),
      );
    run = [];
  };
  const counts = new Map<string, number>();
  for (const block of page.blocks) {
    if (plain(block)) {
      run.push(block);
      continue;
    }
    close();
    const name = blockKinds[block.kind] ?? "Bloco";
    counts.set(name, (counts.get(name) ?? 0) + 1);
    fields.push({
      key: block.id,
      label: name + " " + counts.get(name),
      blocks: [block.id],
      text: block.text,
    });
  }
  close();
  if (page.blocks.length && !plain(page.blocks.at(-1)!)) text([], "");
  return fields;
}

export function PlainForm({
  page,
  save,
}: {
  page: Page;
  save: (change: {
    title: string;
    tags: string[];
    edits: { blocks: string[]; text: string }[];
  }) => Promise<boolean>;
}) {
  const [drafts, setDrafts] = useState<Record<string, Draft>>({});
  const [busy, setBusy] = useState(false);
  const fields = contentFields(page);
  const originals = new Map<string, string>([
    ["title", page.title],
    ["tags", page.tags.join(", ")],
    ...fields.map(({ key, text }) => [key, text] as const),
  ]);
  // What somebody else changed meanwhile is never overwritten in silence.
  const lost = Object.entries(drafts).filter(
    ([key, draft]) => originals.get(key) !== draft.from,
  );
  const value = (key: string) => {
    const draft = drafts[key];
    const original = originals.get(key) ?? "";
    return draft && draft.from === original ? draft.text : original;
  };
  const discard = (key: string) =>
    setDrafts((all) =>
      Object.fromEntries(Object.entries(all).filter(([id]) => id !== key)),
    );
  const write = (key: string, label: string, text: string) => {
    const from = originals.get(key) ?? "";
    if (text === from) discard(key);
    else setDrafts((all) => ({ ...all, [key]: { label, from, text } }));
  };
  async function submit() {
    setBusy(true);
    try {
      const saved = await save({
        title: value("title"),
        tags: value("tags")
          .split(",")
          .map((tag) => tag.trim())
          .filter(Boolean),
        edits: fields.flatMap(({ key, blocks, text }) =>
          value(key) === text ? [] : [{ blocks, text: value(key) }],
        ),
      });
      if (saved) setDrafts({});
    } finally {
      setBusy(false);
    }
  }
  return (
    <form
      className="km-plain-form"
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      {lost.map(([key, draft]) => (
        <div key={key} role="alert">
          <p>
            “{draft.label}” mudou enquanto você escrevia. Copie o que precisar
            do seu texto e descarte-o para continuar.
          </p>
          <pre>{draft.text}</pre>
          <button type="button" onClick={() => discard(key)}>
            Descartar meu texto
          </button>
        </div>
      ))}
      <label>
        Título{" "}
        <input
          name="title"
          value={value("title")}
          onChange={(event) => write("title", "Título", event.target.value)}
          required
          maxLength={160}
        />
      </label>
      {fields.map(({ key, label }) => (
        <label key={key}>
          {label}{" "}
          <textarea
            aria-label={label}
            value={value(key)}
            onChange={(event) => write(key, label, event.target.value)}
          />
        </label>
      ))}
      {fields.length > 1 && (
        <p>
          Cada tabela, diagrama ou destaque tem o seu campo e mantém o tipo.
          Para mover ou excluir um deles, use o editor colaborativo.
        </p>
      )}
      <label>
        Tags{" "}
        <input
          name="tags"
          value={value("tags")}
          onChange={(event) => write("tags", "Tags", event.target.value)}
        />
      </label>
      <button disabled={busy || lost.length > 0}>Salvar documento</button>
    </form>
  );
}
