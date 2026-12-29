import { useCallback, useEffect, useState, type ReactNode } from "react";

type Request = <T>(
  path: string,
  method?: string,
  body?: Record<string, unknown>,
) => Promise<T>;
type State = "off" | "preparing" | "evaluating" | "on" | "error";
type Row = {
  tenant_id: string;
  model: string | null;
  state: State;
  problem: string | null;
  answering: string | null;
  search: string | null;
};
type Overview = {
  ollama: "ready" | "stopped" | "disconnected";
  models: string[];
  tenants: Row[];
};

const states: Record<State, string> = {
  off: "Desligada",
  preparing: "Preparando",
  evaluating: "Avaliando o modelo",
  on: "Ligada",
  error: "Com erro",
};
const problems: Record<string, string> = {
  stopped:
    "O Ollama não respondeu. Inicie o Ollama nesta máquina e tente de novo.",
  disconnected:
    "A ligação com o Ollama está parada. Execute “make start” e tente de novo.",
  missing:
    "O modelo de respostas ou o de busca não está nesta máquina. Baixe-o e tente de novo.",
  retired:
    "A administração da empresa desativou este modelo. Escolha outro ou peça a ela que o ative de novo em “Modelos de IA”.",
  changed:
    "A administração da empresa trocou o modelo durante a preparação. A escolha dela foi mantida.",
  refused: "O modelo não respondeu ao teste. Tente de novo ou escolha outro.",
  evaluation:
    "O modelo não passou na avaliação e não foi ativado. Escolha outro.",
  unexpected: "A preparação parou no meio. Tente de novo.",
};
const bridge: Record<Overview["ollama"], string> = {
  ready: "O Ollama está respondendo.",
  stopped:
    "O Ollama não está respondendo. O Chat fica sem respostas escritas até você iniciá-lo nesta máquina. O resto do sistema continua funcionando.",
  disconnected:
    "A ligação com o Ollama está parada. Execute “make start” nesta máquina. O resto do sistema continua funcionando.",
};
const working = (state?: State) =>
  state === "preparing" || state === "evaluating";

export type LocalAi = {
  overview: Overview | undefined;
  busy: boolean;
  change: (tenant: string, enabled: boolean, model?: string) => void;
  notice: ReactNode;
};

export function useLocalAi(request: Request): LocalAi {
  const [overview, setOverview] = useState<Overview>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(
    () =>
      request<Overview>("/platform/local-ai").then(
        (result) => {
          setOverview(result);
          setProblem("");
        },
        (error: Error) => setProblem(error.message),
      ),
    [request],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const waiting = overview?.tenants.some(({ state }) => working(state));
  useEffect(() => {
    if (!waiting) return;
    // The work goes on without this page. It only stops asking after a while.
    const until = Date.now() + 480000;
    const timer = setInterval(() => {
      if (Date.now() > until) clearInterval(timer);
      else void refresh();
    }, 3000);
    return () => clearInterval(timer);
  }, [waiting, refresh]);

  async function save(tenant: string, enabled: boolean, model?: string) {
    setBusy(true);
    setProblem("");
    try {
      await request("/platform/tenants/" + tenant + "/local-ai", "PUT", {
        enabled,
        ...(enabled ? { model } : {}),
      });
      await refresh();
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return {
    overview,
    busy,
    change: (...choice) => void save(...choice),
    notice: (
      <section aria-label="IA local">
        <h3>IA local</h3>
        {overview ? (
          <p>
            {bridge[overview.ollama]}
            {overview.ollama === "ready" &&
              (overview.models.length
                ? " Modelos disponíveis: " + overview.models.join(", ") + "."
                : " Nenhum modelo autorizado está nesta máquina.")}
          </p>
        ) : (
          !problem && <p>Consultando a IA local…</p>
        )}
        {problem && <p role="alert">{problem}</p>}
        <button type="button" disabled={busy} onClick={() => void refresh()}>
          Atualizar
        </button>
      </section>
    ),
  };
}

export function LocalAiControl({
  company,
  control: { overview, busy, change },
}: {
  company: { tenant_id: string; name: string; state: string };
  control: LocalAi;
}) {
  const [chosen, setChosen] = useState("");
  if (!overview) return null;
  const row = overview.tenants.find(
    ({ tenant_id }) => tenant_id === company.tenant_id,
  );
  const state = row?.state ?? "off";
  const model = chosen || row?.model || overview.models[0] || "";
  const offered =
    row?.model && !overview.models.includes(row.model)
      ? [row.model, ...overview.models]
      : overview.models;
  const available =
    company.state === "active" && overview.models.includes(model);
  const enable =
    state === "error" && model === row?.model
      ? "Tentar de novo"
      : state === "off"
        ? "Ligar IA"
        : "Usar este modelo";
  return (
    <div role="group" aria-label={"IA local de " + company.name}>
      <strong role="status">{states[state]}</strong>
      {row?.answering && state !== "off" && (
        <p>
          Responde com {row.answering}
          {row.answering !== row.model && ` até ${row.model} ficar pronto`}.
        </p>
      )}
      {state === "on" && !row?.answering && (
        <p>A administração da empresa desativou o modelo.</p>
      )}
      {state !== "off" && row?.search === "building" && (
        <p>A busca por significado ainda está sendo preparada.</p>
      )}
      {state === "error" && (
        <p role="alert">
          {problems[row?.problem ?? ""] ?? problems.unexpected}
        </p>
      )}
      {offered.length > 0 && company.state === "active" && (
        <label>
          Modelo{" "}
          <select
            value={model}
            disabled={busy || working(state)}
            onChange={(event) => setChosen(event.target.value)}
          >
            {offered.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
      )}
      {!working(state) && (state !== "on" || model !== row?.model) && (
        <button
          type="button"
          disabled={busy || !available}
          onClick={() => change(company.tenant_id, true, model)}
        >
          {enable}
        </button>
      )}
      {state !== "off" && (
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            if (
              window.confirm(
                `Desligar a IA de ${company.name}? As próximas perguntas ficam sem resposta escrita.`,
              )
            )
              change(company.tenant_id, false);
          }}
        >
          Desligar IA
        </button>
      )}
    </div>
  );
}
