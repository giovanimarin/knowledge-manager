import { useCallback, useEffect, useState } from "react";

type Request = <T>(
  path: string,
  method?: string,
  body?: Record<string, unknown>,
) => Promise<T>;
type Restore = {
  id: string;
  name: string;
  taken_at: string;
  state: "queued" | "running" | "done" | "failed";
  stage: string | null;
  done: number;
  total: number;
  problem: string | null;
  done_at: string | null;
  pause_ms: number | null;
  late_changes: number | null;
  held: number | null;
  undo: boolean;
  undoable: boolean;
};
type Overview = {
  companies: { id: string; name: string }[];
  restores: Restore[];
};
type Preview = {
  name: string;
  taken_at: string;
  pages_created: number;
  pages_changed: number;
  files_sent: number;
  questions: number;
  pause_seconds: number;
};
type Backup = { id: string; taken_at: string };

const stages: Record<string, string> = {
  opening: "Abrindo o backup em uma área separada",
  schema: "Montando o banco na área separada",
  copying: "Separando os dados desta empresa",
  files: "Trazendo os arquivos que faltam",
  rehearsing: "Conferindo o que volta",
  safety_checking: "Fazendo o backup de segurança",
  safety_database: "Fazendo o backup de segurança",
  safety_files: "Fazendo o backup de segurança",
  safety_verifying: "Conferindo o backup de segurança",
  changing: "Trocando os dados. Só esta empresa espera",
};
const problems: Record<string, string> = {
  disk_full: "Falta espaço no disco desta máquina. Libere espaço.",
  corrupted: "Este backup está danificado. Escolha outra data.",
  missing_file: "Falta um arquivo neste backup. Escolha outra data.",
  backup_gone: "O arquivo deste backup não está mais na pasta.",
  no_company: "Esta empresa ainda não existia nesse backup.",
  no_key: "Falta a chave de recuperação dos backups.",
  area_down:
    "O banco da área separada não está respondendo. Execute “make start” nesta máquina.",
  unknown_table:
    "Esta versão do sistema tem dados que a restauração ainda não conhece. Não repita e procure o suporte.",
  interrupted: "O serviço parou antes de terminar. Peça de novo.",
};
const day = (value: string) => new Date(value).toLocaleString("pt-BR");
const seconds = (ms: number) =>
  (ms / 1000).toLocaleString("pt-BR", { maximumFractionDigits: 1 }) + " s";

export function PlatformRestores({
  request,
  backups,
}: {
  request: Request;
  backups: Backup[];
}) {
  const [overview, setOverview] = useState<Overview>();
  const [company, setCompany] = useState("");
  const [backup, setBackup] = useState("");
  const [preview, setPreview] = useState<Preview>();
  const [typed, setTyped] = useState("");
  const [undoing, setUndoing] = useState<Restore>();
  const [problem, setProblem] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  const refresh = useCallback(
    () => request<Overview>("/platform/restores").then(setOverview),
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
  const working = overview?.restores.some(({ state }) =>
    ["queued", "running"].includes(state),
  );
  useEffect(() => {
    if (!working) return;
    const timer = setInterval(() => {
      refresh().catch((error: Error) => setProblem(error.message));
    }, 2000);
    return () => clearInterval(timer);
  }, [working, refresh]);

  const chosenBackup = backup || backups[0]?.id;
  const chosenCompany = company || overview?.companies[0]?.id;
  const close = () => {
    setPreview(undefined);
    setUndoing(undefined);
    setTyped("");
  };
  const start = () =>
    act(async () => {
      if (undoing)
        await request(`/platform/restores/${undoing.id}/undo`, "POST", {
          name: typed,
        });
      else
        await request("/platform/restores", "POST", {
          company: chosenCompany,
          backup: chosenBackup,
          name: typed,
        });
      close();
      await refresh();
      setStatus("Pedido registrado. Você pode fechar esta página.");
    });
  const expected = undoing?.name ?? preview?.name;

  return (
    <details
      onToggle={(event) => {
        if (event.currentTarget.open && !overview) void act(refresh);
      }}
    >
      <summary>Voltar uma empresa para a data de um backup</summary>
      <section aria-label="Voltar uma empresa">
        <p>
          Voltam páginas, arquivos enviados, comentários, conversas e lacunas. O
          que a empresa criou depois do backup sai do ar. Pessoas, permissões, o
          lugar das páginas que ainda existem, plano, IA, conectores e canais
          ficam como estão hoje. O que foi apagado de vez ou retirado das
          respostas não volta. As outras empresas não são afetadas.
        </p>
        {problem && <p role="alert">{problem}</p>}
        {status && <p role="status">{status}</p>}
        {overview && !!backups.length && (
          <>
            <label>
              Empresa{" "}
              <select
                value={chosenCompany}
                onChange={(event) => {
                  setCompany(event.target.value);
                  close();
                }}
              >
                {overview.companies.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Backup{" "}
              <select
                value={chosenBackup}
                onChange={(event) => {
                  setBackup(event.target.value);
                  close();
                }}
              >
                {backups.map(({ id, taken_at }) => (
                  <option key={id} value={id}>
                    {day(taken_at)}
                  </option>
                ))}
              </select>
            </label>
            <button
              type="button"
              disabled={busy || working}
              onClick={() =>
                void act(async () => {
                  close();
                  setPreview(
                    await request<Preview>(
                      "/platform/restores/preview",
                      "POST",
                      { company: chosenCompany, backup: chosenBackup },
                    ),
                  );
                })
              }
            >
              Ver o que muda
            </button>
          </>
        )}
        {(preview || undoing) && (
          <form
            aria-label="Confirmar a volta"
            onSubmit={(event) => {
              event.preventDefault();
              void start();
            }}
          >
            {preview && (
              <>
                <h4>
                  {preview.name} volta para {day(preview.taken_at)}
                </h4>
                <ul>
                  <li>
                    Páginas criadas depois, que saem: {preview.pages_created}
                  </li>
                  <li>
                    Páginas alteradas depois, que voltam:{" "}
                    {preview.pages_changed}
                  </li>
                  <li>
                    Arquivos enviados ou trocados depois: {preview.files_sent}
                  </li>
                  <li>
                    Perguntas feitas depois, que saem: {preview.questions}
                  </li>
                  <li>
                    Pausa estimada só para esta empresa: {preview.pause_seconds}{" "}
                    s
                  </li>
                </ul>
              </>
            )}
            {undoing && (
              <h4>
                Desfazer: {undoing.name} volta para o momento antes da troca. O
                que ela criou depois da troca sai do ar.
              </h4>
            )}
            <p>
              Antes da troca, o sistema faz um backup de segurança, que permite
              desfazer. O que for escrito entre esse backup e a troca não volta
              com “Desfazer”. Peça para a empresa parar de usar por alguns
              minutos. No fim, as pessoas dela entram de novo.
            </p>
            <label>
              Digite o nome da empresa para confirmar: {expected}
              <input
                value={typed}
                autoComplete="off"
                maxLength={160}
                onChange={(event) => setTyped(event.target.value)}
              />
            </label>
            <div>
              {" "}
              <button disabled={busy || typed.trim() !== expected?.trim()}>
                {undoing ? "Desfazer a volta" : "Voltar a empresa"}
              </button>{" "}
              <button type="button" onClick={close}>
                Cancelar
              </button>
            </div>
          </form>
        )}
        {!!overview?.restores.length && (
          <ul aria-label="Pedidos de volta">
            {overview.restores.map((item) => (
              <li key={item.id}>
                <strong>{item.name}</strong>,{" "}
                {item.undo
                  ? "desfazer a volta"
                  : "para o backup de " + day(item.taken_at)}
                :{" "}
                {item.state === "done" ? (
                  <>
                    pronto em {day(item.done_at!)}. A empresa esperou{" "}
                    {seconds(item.pause_ms ?? 0)}.
                    {!!item.late_changes &&
                      ` ${item.late_changes} mudanças feitas depois do backup de segurança não voltam com “Desfazer”.`}{" "}
                    {!!item.held &&
                      `${item.held} páginas não voltaram, porque a pasta ou o espaço que as protegia não existe mais. `}
                    {item.undoable && (
                      <button
                        type="button"
                        disabled={busy || working}
                        onClick={() => {
                          close();
                          setUndoing(item);
                        }}
                      >
                        Desfazer
                      </button>
                    )}
                  </>
                ) : item.state === "failed" ? (
                  <span role="alert">
                    não foi feito, e a empresa continua como estava.{" "}
                    {problems[item.problem ?? ""] ?? "Tente de novo."}
                  </span>
                ) : (
                  <span role="status">
                    {item.state === "queued"
                      ? "na fila"
                      : (stages[item.stage ?? ""] ?? "Preparando")}
                    {item.total > 0 &&
                      ` · ${Math.floor((item.done / item.total) * 100)}%`}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </section>
    </details>
  );
}
