import { useCallback, useEffect, useState } from "react";

type Request = <T>(
  path: string,
  method?: string,
  body?: Record<string, unknown>,
) => Promise<T>;
type Overview = {
  service: boolean;
  backups: { id: string; taken_at: string }[];
  catalog: {
    id: string;
    backup_id: string;
    taken_at: string;
    state: "queued" | "ready" | "failed";
    problem: string | null;
  } | null;
  copies: {
    id: string;
    title: string | null;
    taken_at: string;
    state: "queued" | "extracted" | "done" | "failed";
    problem: string | null;
    private: boolean;
  }[];
};
type Listing = {
  spaces: { id: string; title: string }[];
  items: {
    page_id: string;
    kind: "page" | "file";
    title: string;
    space_title: string;
    updated_at: string;
  }[];
  more: boolean;
};

const problems: Record<string, string> = {
  erased: "Este item foi apagado de vez e não volta pelo backup.",
  no_access:
    "Você não tem hoje permissão para ler e administrar este item, ou para criar conteúdo.",
  quota: "A empresa está sem espaço contratado para os arquivos deste item.",
  disk_full: "Falta espaço no disco do sistema. Fale com o operador.",
  corrupted: "Este backup está danificado. Escolha outra data.",
  missing_file: "Falta um arquivo neste backup. Escolha outra data.",
  backup_gone: "Este backup não está mais guardado. Escolha outra data.",
  area_down:
    "O serviço que abre os backups não está respondendo. Fale com o operador.",
  interrupted: "O serviço parou durante a leitura. Tente de novo.",
  unexpected: "Não foi possível concluir. Tente de novo.",
};
const day = (value: string) => new Date(value).toLocaleString("pt-BR");

export function Recovery({ request }: { request: Request }) {
  const [overview, setOverview] = useState<Overview>();
  const [listing, setListing] = useState<Listing>();
  const [backup, setBackup] = useState("");
  const [space, setSpace] = useState("");
  const [term, setTerm] = useState("");
  const [chosen, setChosen] = useState<string[]>([]);
  const [problem, setProblem] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [asked, setAsked] = useState(false);

  const refresh = useCallback(
    () => request<Overview>("/backup-items").then(setOverview),
    [request],
  );
  const act = async (action: () => Promise<void>) => {
    setBusy(true);
    setProblem("");
    setStatus("");
    try {
      await action();
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  };
  // Asked for by a button, because it needs the code of the authenticator.
  const start = () =>
    act(async () => {
      await refresh();
      setAsked(true);
    });
  const catalog = overview?.catalog;
  const working =
    catalog?.state === "queued" ||
    overview?.copies.some(({ state }) =>
      ["queued", "extracted"].includes(state),
    );
  useEffect(() => {
    if (!asked || !working) return;
    const timer = setInterval(() => {
      refresh().catch((error: Error) => setProblem(error.message));
    }, 2000);
    return () => clearInterval(timer);
  }, [asked, working, refresh]);

  const ready = catalog?.state === "ready" ? catalog.id : null;
  useEffect(() => {
    if (!ready) return;
    let current = true;
    const timer = setTimeout(() => {
      request<Listing>(
        `/backup-items/catalogs/${ready}?` +
          new URLSearchParams({ q: term, space }),
      ).then(
        (result) => {
          if (current) setListing(result);
        },
        (error: Error) => {
          if (current) setProblem(error.message);
        },
      );
    }, 250);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [ready, term, space, request]);

  const open = () =>
    act(async () => {
      setListing(undefined);
      setChosen([]);
      setSpace("");
      await request("/backup-items/catalogs", "POST", {
        backup: backup || overview!.backups[0]!.id,
      });
      await refresh();
    });
  const recover = () =>
    act(async () => {
      await request(`/backup-items/catalogs/${ready}/copies`, "POST", {
        pages: chosen,
      });
      setChosen([]);
      await refresh();
      setStatus("Pedido registrado. Você pode fechar esta página.");
    });
  const shown = listing?.items ?? [];
  const all =
    shown.length > 0 && shown.every(({ page_id }) => chosen.includes(page_id));

  return (
    <section aria-label="Recuperar do backup">
      <p>
        Traga de volta uma página ou um arquivo como estava em um backup. O item
        volta como cópia, em rascunho, sem substituir nada, e só aparece nas
        respostas depois de publicado. O que foi apagado de vez não volta. O que
        está na lixeira pode ser restaurado por ela.
      </p>
      {problem && <p role="alert">{problem}</p>}
      {status && <p role="status">{status}</p>}
      {!overview ? (
        <button type="button" disabled={busy} onClick={() => void start()}>
          Ver backups disponíveis
        </button>
      ) : !overview.backups.length ? (
        <p>Ainda não há backup. O operador da plataforma faz os backups.</p>
      ) : (
        <>
          <label>
            Data do backup{" "}
            <select
              value={backup || overview.backups[0]!.id}
              onChange={(event) => setBackup(event.target.value)}
            >
              {overview.backups.map(({ id, taken_at }) => (
                <option key={id} value={id}>
                  {day(taken_at)}
                </option>
              ))}
            </select>
          </label>
          <button
            type="button"
            disabled={busy || catalog?.state === "queued"}
            onClick={() => void open()}
          >
            Ver itens deste backup
          </button>
          {!overview.service && (
            <p role="status">
              O serviço que abre os backups está parado. Seu pedido fica
              guardado e continua quando ele voltar.
            </p>
          )}
          {catalog?.state === "queued" && (
            <p role="status">
              Abrindo o backup de {day(catalog.taken_at)}. Pode levar alguns
              minutos. O sistema continua em uso.
            </p>
          )}
          {catalog?.state === "failed" && (
            <p role="alert">
              {problems[catalog.problem ?? ""] ?? problems.unexpected}
            </p>
          )}
          {ready && listing && (
            <>
              <h3>Itens no backup de {day(catalog!.taken_at)}</h3>
              <label>
                Espaço{" "}
                <select
                  value={space}
                  onChange={(event) => setSpace(event.target.value)}
                >
                  <option value="">Todos</option>
                  {listing.spaces.map(({ id, title }) => (
                    <option key={id} value={id}>
                      {title}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Título{" "}
                <input
                  type="search"
                  value={term}
                  maxLength={120}
                  onChange={(event) => setTerm(event.target.value)}
                />
              </label>
              {shown.length ? (
                <div className="km-table-scroll">
                  <table className="km-data-table">
                    <thead>
                      <tr>
                        <th scope="col">
                          <input
                            type="checkbox"
                            aria-label="Marcar todos os itens mostrados"
                            checked={all}
                            onChange={() =>
                              setChosen(
                                all ? [] : shown.map(({ page_id }) => page_id),
                              )
                            }
                          />
                        </th>
                        <th scope="col">Título</th>
                        <th scope="col">Tipo</th>
                        <th scope="col">Espaço</th>
                        <th scope="col">Última mudança</th>
                      </tr>
                    </thead>
                    <tbody>
                      {shown.map((item) => (
                        <tr key={item.page_id}>
                          <td>
                            <input
                              type="checkbox"
                              aria-label={"Marcar " + item.title}
                              checked={chosen.includes(item.page_id)}
                              onChange={(event) =>
                                setChosen((before) =>
                                  event.target.checked
                                    ? [...before, item.page_id]
                                    : before.filter(
                                        (page) => page !== item.page_id,
                                      ),
                                )
                              }
                            />
                          </td>
                          <td>{item.title}</td>
                          <td>{item.kind === "file" ? "Arquivo" : "Página"}</td>
                          <td>{item.space_title}</td>
                          <td>{day(item.updated_at)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : (
                <p>Nenhum item encontrado.</p>
              )}
              {listing.more && (
                <p>
                  Há mais itens. Use o espaço ou o título para encontrá-los.
                </p>
              )}
              <button
                type="button"
                disabled={busy || !chosen.length || chosen.length > 100}
                onClick={() => void recover()}
              >
                Recuperar como rascunho
                {chosen.length > 0 && ` (${chosen.length})`}
              </button>
            </>
          )}
          {!!overview.copies.length && (
            <>
              <h3>Itens recuperados</h3>
              <ul>
                {overview.copies.map((copy) => (
                  <li key={copy.id}>
                    <strong>{copy.title ?? "Item sem acesso"}</strong>, backup
                    de {day(copy.taken_at)}:{" "}
                    {copy.state === "done"
                      ? copy.private
                        ? "pronto no espaço “Recuperados do backup”, que só você vê. Para compartilhar, abra o documento e use “Mover ou duplicar documento”."
                        : "pronto como rascunho, no mesmo espaço do original."
                      : copy.state === "failed"
                        ? (problems[copy.problem ?? ""] ?? problems.unexpected)
                        : "recuperando…"}
                  </li>
                ))}
              </ul>
            </>
          )}
        </>
      )}
    </section>
  );
}
