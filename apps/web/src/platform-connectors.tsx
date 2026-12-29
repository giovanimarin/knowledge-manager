import { useCallback, useEffect, useState } from "react";

type Request = <T>(
  path: string,
  method?: string,
  body?: Record<string, unknown>,
) => Promise<T>;
type Release = {
  tenant_id: string;
  provider: string;
  enabled: boolean;
  connections: number;
  last_read_at: string | null;
  waiting: number;
  problems: string[];
};
type Overview = { connectors: string[]; releases: Release[] };

const names: Record<string, string> = {
  github: "GitHub",
  gcs: "Google Cloud Storage",
  drive: "Google Drive",
};
// The operator learns the kind of problem, never which file or folder has it.
const problems: Record<string, string> = {
  not_found: "Uma origem não foi encontrada ou a chave não permite ler.",
  key_rejected: "Uma chave foi recusada.",
  api_disabled: "A API do Google está desligada no projeto da chave.",
  moved: "Uma origem mudou de endereço.",
  replaced: "Uma origem foi trocada por outra de mesmo nome.",
  owner_left: "Quem conectou saiu da empresa.",
  approval_required: "O espaço passou a exigir aprovação.",
  owner_access: "Quem conectou perdeu a permissão no espaço.",
  branch_missing: "Uma ramificação não existe mais.",
  too_many_files: "Uma origem passa do limite de arquivos.",
  nothing_found: "Uma origem não tem arquivos de um tipo aceito.",
  rate_limited:
    "Uma origem pediu para esperar. A leitura continua sozinha em alguns minutos.",
  unavailable:
    "Uma origem não respondeu. Uma nova tentativa é feita sozinha em alguns minutos.",
  storage_full: "O espaço de armazenamento da empresa acabou.",
};
const byCompany = " A empresa vê o que fazer em Fontes.";

export function useConnectors(request: Request) {
  const [overview, setOverview] = useState<Overview>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(
    () =>
      request<Overview>("/platform/connectors").then(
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
  const waiting = overview?.releases.some(
    ({ enabled, waiting, problems }) =>
      enabled && waiting > 0 && !problems.length,
  );
  useEffect(() => {
    if (!waiting) return;
    const until = Date.now() + 120000;
    const timer = setInterval(() => {
      if (Date.now() > until) clearInterval(timer);
      else void refresh();
    }, 3000);
    return () => clearInterval(timer);
  }, [waiting, refresh]);

  async function save(tenant: string, provider: string, enabled: boolean) {
    setBusy(true);
    setProblem("");
    try {
      await request(
        `/platform/tenants/${tenant}/connectors/${provider}`,
        "PUT",
        { enabled },
      );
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
    problem,
    change: (tenant: string, provider: string, enabled: boolean) =>
      void save(tenant, provider, enabled),
  };
}

export function ConnectorControl({
  company,
  control: { overview, busy, change },
}: {
  company: { tenant_id: string; name: string; state: string };
  control: ReturnType<typeof useConnectors>;
}) {
  if (!overview) return null;
  return (
    <ul
      className="km-company-connectors"
      aria-label={"Conectores de " + company.name}
    >
      {overview.connectors.map((provider) => {
        const row = overview.releases.find(
          (release) =>
            release.tenant_id === company.tenant_id &&
            release.provider === provider,
        );
        const name = names[provider] ?? provider;
        const enabled = row?.enabled ?? false;
        return (
          <li key={provider}>
            <strong>{name}</strong>{" "}
            <span>{enabled ? "Ligado" : "Desligado"}</span>
            {!!row?.connections && (
              <p>
                {row.connections === 1
                  ? "1 conexão. "
                  : row.connections + " conexões. "}
                {row.last_read_at
                  ? "Última leitura em " +
                    new Date(row.last_read_at).toLocaleString("pt-BR") +
                    "."
                  : "Ainda não houve leitura."}
              </p>
            )}
            {enabled && !!row?.waiting && !row.problems.length && (
              <p>Conferindo a origem antes de mostrar o conteúdo de novo.</p>
            )}
            {enabled && !!row?.problems.length && (
              <p role="alert">
                {row.problems
                  .map((code) => problems[code] ?? "Uma leitura falhou.")
                  .join(" ")}
                {byCompany}
              </p>
            )}
            {(enabled || company.state === "active") && (
              <button
                type="button"
                disabled={busy}
                aria-label={`${enabled ? "Desligar" : "Ligar"} ${name} de ${company.name}`}
                onClick={() => {
                  if (
                    !enabled ||
                    window.confirm(
                      `Desligar ${name} de ${company.name}? O conteúdo que veio dele deixa de aparecer nas respostas, mas não é apagado. Ao ligar de novo, ele volta depois que a origem confirmar o acesso.`,
                    )
                  )
                    change(company.tenant_id, provider, !enabled);
                }}
              >
                {enabled ? "Desligar" : "Ligar"}
              </button>
            )}
          </li>
        );
      })}
    </ul>
  );
}
