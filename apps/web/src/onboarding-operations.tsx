import { stateLabel } from "./labels";
import { useEffect, useState, type FormEvent } from "react";

type Request = <T>(
  path: string,
  method?: string,
  data?: Record<string, unknown>,
) => Promise<T>;
type Entry = { id: string; title: string };
type Item = {
  id: string;
  state?: string;
  title?: string;
  name?: string;
  active?: boolean;
  model?: string;
  profile_id?: string;
  approved_at?: string | null;
  metrics?: { passed?: boolean };
};

const endpoints = [
  "/ingestion/sources",
  "/provider-profiles",
  "/installations",
  "/evaluation-runs",
] as const;

export function OnboardingOperations({
  request,
  revision,
  mode,
  view,
}: {
  request: Request;
  revision: number;
  mode: "knowledge" | "channels";
  view: string;
}) {
  const [records, setRecords] = useState<Item[][]>([[], [], [], []]);
  const [current, setCurrent] = useState(0);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [pending, setPending] = useState(false);
  const [expanded, setExpanded] = useState(view !== "all");
  const [inventory, setInventory] = useState<
    "loading" | "ready" | "unavailable"
  >("loading");
  const sourceView = ["all", "external", "index", "internal"].includes(view);
  const modelView = ["all", "models", "evaluation"].includes(view);

  useEffect(() => {
    if (!expanded) return;
    let live = true;
    void Promise.all(
      endpoints.map((path) =>
        (
          mode === "channels"
            ? path === "/installations"
            : path === "/ingestion/sources"
              ? sourceView
              : path !== "/installations" && modelView
        )
          ? request<Item[]>(path)
          : Promise.resolve([]),
      ),
    ).then(
      (items) => {
        if (live) {
          setRecords(items);
          setInventory("ready");
        }
      },
      () => {
        if (live) setInventory("unavailable");
      },
    );
    return () => {
      live = false;
    };
  }, [request, revision, current, expanded, mode, sourceView, modelView]);

  async function act(
    path: string,
    method: string,
    body: Record<string, unknown>,
    message: string,
  ) {
    setPending(true);
    setStatus("");
    setError("");
    try {
      await request(path, method, body);
      setCurrent((number) => number + 1);
      setStatus(message);
    } catch {
      setError(
        "Operação recusada. Confira as permissões, o MFA e o estado da integração.",
      );
    } finally {
      setPending(false);
    }
  }

  function connect(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = new FormData(form);
    const { sourceId, provider, target, runnerId, credential, webhookSecret } =
      Object.fromEntries(fields);
    let principalMapping: unknown;
    if (fields.get("principalMapping")) {
      try {
        principalMapping = JSON.parse(String(fields.get("principalMapping")));
        if (!Array.isArray(principalMapping))
          throw new Error("Invalid mapping");
      } catch {
        setError("Informe o mapeamento de acesso como lista JSON.");
        return;
      }
    }
    const secret = form.elements.namedItem("credential");
    const webhook = form.elements.namedItem("webhookSecret");
    if (secret instanceof HTMLInputElement) secret.value = "";
    if (webhook instanceof HTMLInputElement) webhook.value = "";
    void act(
      "/ingestion/sources/" + String(sourceId) + "/connection",
      "PUT",
      {
        provider,
        ...(target ? { target } : {}),
        ...(runnerId ? { runnerId } : {}),
        ...(credential ? { credential } : {}),
        ...(webhookSecret ? { webhookSecret } : {}),
        ...(principalMapping ? { principalMapping } : {}),
      },
      "Conexão salva.",
    );
  }

  const sources: Entry[] = (records[0] ?? []).map((source) => ({
    id: source.id,
    title: source.title ?? source.id,
  }));
  const profiles = records[1] ?? [];
  const installations = records[2] ?? [];
  const evaluations = records[3] ?? [];
  // Nothing to test or turn on until something is registered.
  if (
    (mode === "channels" || view === "external") &&
    inventory === "ready" &&
    records.every((items) => !items.length)
  )
    return null;

  return (
    <details
      open={view !== "all" ? true : undefined}
      onToggle={(event) => setExpanded(event.currentTarget.open)}
    >
      <summary>
        {mode === "knowledge"
          ? "Conexões e validação de modelos"
          : "Testes e ativação de canais"}
      </summary>
      {inventory === "loading" && (
        <p className="km-skeleton" role="status">
          Carregando configurações…
        </p>
      )}
      {inventory === "unavailable" && (
        <p role="alert">
          Não foi possível consultar as configurações.{" "}
          <button
            type="button"
            onClick={() => {
              setInventory("loading");
              setCurrent(current + 1);
            }}
          >
            Tentar novamente
          </button>
        </p>
      )}
      {inventory === "ready" && records.every((items) => !items.length) && (
        <p>
          Nenhum registro disponível. Comece cadastrando uma fonte, um perfil ou
          uma instalação na seção correspondente.
        </p>
      )}
      {sources.length > 0 && (
        <form onSubmit={connect}>
          <h4>Conexão de fonte</h4>
          <label>
            Fonte
            <select name="sourceId" required>
              {sources.map((source) => (
                <option key={source.id} value={source.id}>
                  {source.title}
                </option>
              ))}
            </select>
          </label>
          <label>
            Provedor do conector{" "}
            <input
              name="provider"
              placeholder="github, drive ou s3"
              maxLength={30}
              required
            />
          </label>
          <label>
            Destino <input name="target" maxLength={400} />
          </label>
          <label>
            ID da credencial de serviço <input name="runnerId" />
          </label>
          <label>
            Credencial remota{" "}
            <input
              type="password"
              name="credential"
              autoComplete="new-password"
            />
          </label>
          <label>
            Segredo de webhook{" "}
            <input
              type="password"
              name="webhookSecret"
              autoComplete="new-password"
            />
          </label>
          <label>
            Mapeamento de acesso em JSON <textarea name="principalMapping" />
          </label>
          <button disabled={pending}>Salvar conexão</button>
        </form>
      )}
      {profiles.map((profile) => {
        const path = "/provider-profiles/" + profile.id;
        const reviewed = evaluations.filter(
          (run) => run.profile_id === profile.id,
        );
        return (
          <section key={profile.id}>
            <h4>
              {profile.model ?? profile.id} · {stateLabel(profile.state ?? "")}
            </h4>
            {profile.state === "draft" && (
              <button
                disabled={pending}
                onClick={() =>
                  void act(
                    path + "/connection-tests",
                    "POST",
                    {},
                    "Modelo validado.",
                  )
                }
              >
                Testar modelo
              </button>
            )}
            {profile.state === "validated" && (
              <>
                <button
                  disabled={pending}
                  onClick={() =>
                    void act(
                      "/evaluation-runs",
                      "POST",
                      { profileId: profile.id },
                      "Avaliação concluída.",
                    )
                  }
                >
                  Avaliar modelo
                </button>
                {reviewed.map((run) => (
                  <p key={run.id}>
                    {run.metrics?.passed
                      ? "Avaliação aprovada nos testes"
                      : "Avaliação sem aprovação"}{" "}
                    {run.metrics?.passed && !run.approved_at && (
                      <button
                        disabled={pending}
                        onClick={() =>
                          void act(
                            "/evaluation-runs/" + run.id + "/approve",
                            "POST",
                            {},
                            "Avaliação aprovada.",
                          )
                        }
                      >
                        Aprovar avaliação
                      </button>
                    )}
                  </p>
                ))}
                {reviewed.some((run) => run.approved_at) && (
                  <button
                    disabled={pending}
                    onClick={() =>
                      void act(
                        path + "/activate",
                        "POST",
                        {},
                        "Modelo ativado.",
                      )
                    }
                  >
                    Ativar modelo
                  </button>
                )}
              </>
            )}
          </section>
        );
      })}
      {installations.map((installation) => {
        const path = "/installations/" + installation.id;
        return (
          <section key={installation.id}>
            <h4>{installation.name ?? installation.id}</h4>
            <button
              disabled={pending}
              onClick={() =>
                void act(path + "/tests", "POST", {}, "Instalação verificada.")
              }
            >
              Testar canal
            </button>
            {!installation.active && (
              <button
                disabled={pending}
                onClick={() =>
                  void act(path, "PATCH", { active: true }, "Canal ativado.")
                }
              >
                Ativar canal
              </button>
            )}
          </section>
        );
      })}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </details>
  );
}
