import { useEffect, useState } from "react";
import { Brand } from "./access-design";

type Example = { id: string; title: string; excerpt: string };

export function Demo() {
  const [input, setInput] = useState("");
  const [query, setQuery] = useState("");
  const [entries, setEntries] = useState<Example[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");

  useEffect(() => {
    const controller = new AbortController();
    void fetch("/v1/demo?" + new URLSearchParams({ q: query }), {
      signal: controller.signal,
    })
      .then(async (response) => {
        if (!response.ok) throw new Error("Demonstração indisponível");
        const payload = (await response.json()) as { entries: Example[] };
        if (controller.signal.aborted) return;
        setEntries(payload.entries);
        setState("ready");
      })
      .catch(() => {
        if (!controller.signal.aborted) setState("error");
      });
    return () => controller.abort();
  }, [query]);

  return (
    <main className="km-entry km-demo">
      <header className="km-header">
        <Brand />
      </header>
      <section aria-label="Demonstração">
        <h1>Demonstração</h1>
        <p>Os documentos são fictícios e a demonstração é somente leitura.</p>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (input === query) return;
            setState("loading");
            setQuery(input);
          }}
        >
          <label>
            Buscar exemplos{" "}
            <input
              value={input}
              maxLength={120}
              onChange={(event) => setInput(event.target.value)}
            />
          </label>
          <button>Buscar</button>
        </form>
        {state === "loading" && <p role="status">Carregando…</p>}
        {state === "error" && <p role="alert">Demonstração indisponível.</p>}
        {state === "ready" &&
          (entries.length === 0 ? (
            <p>Nenhum exemplo encontrado.</p>
          ) : (
            <ul>
              {entries.map((item) => (
                <li key={item.id}>
                  <h2>{item.title}</h2>
                  <p>{item.excerpt}</p>
                </li>
              ))}
            </ul>
          ))}
        <a href="/">Voltar para o acesso</a>
      </section>
    </main>
  );
}
