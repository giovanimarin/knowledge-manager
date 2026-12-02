import { TaskDrawer } from "./module-experience";
import "./integration-layout.css";
import { OnboardingOperations } from "./onboarding-operations";
import { downloadFile } from "./wiki-transfer";
import { useEffect, useState, type FormEvent } from "react";

type Request = <T>(
  path: string,
  method?: string,
  data?: Record<string, unknown>,
) => Promise<T>;

type Space = { id: string; title: string };

export function OnboardingResources({
  request,
  mode = "knowledge",
  view = "all",
}: {
  request: Request;
  mode?: "knowledge" | "channels";
  view?: string;
}) {
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [spaceStatus, setSpaceStatus] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [trial, setTrial] = useState(false);
  const [revision, setRevision] = useState(0);

  useEffect(() => {
    if (mode !== "knowledge") return;
    let active = true;
    setSpaceStatus("Carregando espaços…");
    void request<Space[]>("/wiki/spaces").then(
      (result) => {
        if (!active) return;
        setSpaces(result);
        setSpaceStatus(result.length ? "" : "Crie um espaço na Wiki primeiro.");
      },
      () => {
        if (active) setSpaceStatus("Não foi possível consultar os espaços.");
      },
    );
    void request<{ plan: string } | null>("/organization/entitlements")
      .then((result) => {
        if (active) setTrial(result?.plan === "trial");
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [request, mode]);

  async function submit(
    event: FormEvent<HTMLFormElement>,
    path: string,
    message: string,
    defaults: Record<string, unknown> = {},
  ) {
    event.preventDefault();
    const form = event.currentTarget;
    const values = Object.fromEntries(new FormData(form));
    setBusy(true);
    setStatus("");
    setError("");
    try {
      await request(path, "POST", { ...values, ...defaults });
      setRevision((number) => number + 1);
      form.reset();
      setStatus(message);
    } catch {
      setError("Não foi possível salvar. Confira os dados e suas permissões.");
    } finally {
      const credential = form.elements.namedItem("credential");
      if (credential instanceof HTMLInputElement) credential.value = "";
      setBusy(false);
    }
  }

  async function exportSpace(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const spaceId = new FormData(event.currentTarget).get("spaceId");
    setBusy(true);
    setStatus("");
    setError("");
    try {
      const job = await request<{ id: string }>("/wiki/export-jobs", "POST", {
        format: "zip",
        spaceId,
      });
      const result = await request<{
        files: { filename: string; data: string }[];
        manifest: { losses: string[] };
      }>("/wiki/export-jobs/" + job.id);
      for (const file of result.files)
        downloadFile(
          file.filename,
          Uint8Array.from(atob(file.data), (byte) => byte.charCodeAt(0)),
        );
      setStatus(["Exportação concluída.", ...result.manifest.losses].join(" "));
    } catch {
      setError("Não foi possível exportar os documentos deste espaço.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      className="km-integrations"
      aria-label="Configuração inicial de integrações"
    >
      {mode === "knowledge" ? (
        <div className="km-tool-grid">
          {(view === "internal" || view === "all") && (
            <TaskDrawer title="Nova fonte">
              {status && <p role="status">{status}</p>}
              {error && <p role="alert">{error}</p>}
              <form
                onSubmit={(event) =>
                  void submit(event, "/ingestion/sources", "Fonte cadastrada.")
                }
              >
                <h4>Fonte de conhecimento</h4>
                <label>
                  Espaço
                  <select
                    name="spaceId"
                    required
                    disabled={!spaces.length || busy}
                  >
                    {spaces.map((space) => (
                      <option key={space.id} value={space.id}>
                        {space.title}
                      </option>
                    ))}
                  </select>
                </label>
                {spaceStatus && <p role="status">{spaceStatus}</p>}
                <label>
                  Nome da fonte
                  <input name="title" maxLength={160} required />
                </label>
                <button disabled={!spaces.length || busy}>
                  Cadastrar fonte
                </button>
              </form>
            </TaskDrawer>
          )}
          {(view === "models" || view === "all") && (
            <TaskDrawer title="Novo perfil de IA">
              {status && <p role="status">{status}</p>}
              {error && <p role="alert">{error}</p>}
              <form
                onSubmit={(event) =>
                  void submit(
                    event,
                    "/provider-profiles",
                    "Perfil salvo em rascunho.",
                    {
                      provider: "ollama",
                      scope: "tenant",
                    },
                  )
                }
              >
                <h4>Modelo local de IA</h4>
                <label>
                  Nome do modelo Ollama
                  <input
                    name="model"
                    maxLength={120}
                    placeholder="Ex.: qwen2.5:1.5b"
                    required
                  />
                </label>
                <button disabled={busy}>Criar perfil</button>
              </form>
            </TaskDrawer>
          )}
        </div>
      ) : (
        <TaskDrawer title="Nova instalação">
          {status && <p role="status">{status}</p>}
          {error && <p role="alert">{error}</p>}
          <form
            onSubmit={(event) =>
              void submit(
                event,
                "/installations",
                "Instalação salva desativada.",
              )
            }
          >
            <h4>Canal</h4>
            <label>
              Provedor
              <select name="provider">
                <option value="whatsapp">WhatsApp</option>
                <option value="teams">Microsoft Teams</option>
              </select>
            </label>
            <label>
              Nome da instalação
              <input name="name" maxLength={160} required />
            </label>
            <label>
              Credencial da instalação em JSON
              <input
                type="password"
                name="credential"
                autoComplete="new-password"
                maxLength={8192}
                required
              />
            </label>
            <button disabled={busy}>Cadastrar canal</button>
          </form>
        </TaskDrawer>
      )}

      <OnboardingOperations
        request={request}
        revision={revision}
        mode={mode}
        view={view}
      />
      {mode === "knowledge" &&
        view === "internal" &&
        trial &&
        spaces.length > 0 && (
          <form onSubmit={(event) => void exportSpace(event)}>
            <h4>Exportar documentos do trial</h4>
            <p>O ZIP inclui os documentos e anexos acessíveis do espaço.</p>
            <label>
              Espaço para exportar
              <select name="spaceId" required disabled={busy}>
                {spaces.map((space) => (
                  <option key={space.id} value={space.id}>
                    {space.title}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={busy}>Baixar ZIP de documentos</button>
          </form>
        )}
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
