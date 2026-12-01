import { useEffect, useState, type FormEvent } from "react";

type Request = <T>(
  path: string,
  method?: string,
  data?: Record<string, unknown>,
) => Promise<T>;

type Space = { id: string; title: string };

export function OnboardingResources({ request }: { request: Request }) {
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [spaceStatus, setSpaceStatus] = useState("");
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    setSpaceStatus("Carregando espaços…");
    void request<Space[]>("/spaces").then(
      (result) => {
        if (!active) return;
        setSpaces(result);
        setSpaceStatus(result.length ? "" : "Crie um espaço na Wiki primeiro.");
      },
      () => {
        if (active) setSpaceStatus("Não foi possível consultar os espaços.");
      },
    );
    return () => {
      active = false;
    };
  }, [request]);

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
      form.reset();
      setStatus(message);
    } catch {
      setError("Não foi possível salvar. Confira os dados e suas permissões.");
    } finally {
      if (form.elements.namedItem("credential") instanceof HTMLInputElement) {
        (form.elements.namedItem("credential") as HTMLInputElement).value = "";
      }
      setBusy(false);
    }
  }

  return (
    <section aria-label="Configuração inicial de integrações">
      <form
        onSubmit={(event) =>
          void submit(event, "/ingestion/sources", "Fonte cadastrada.")
        }
      >
        <h4>Fonte de conhecimento</h4>
        <label>
          Espaço
          <select name="spaceId" required disabled={!spaces.length || busy}>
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
        <button disabled={!spaces.length || busy}>Cadastrar fonte</button>
      </form>
      <form
        onSubmit={(event) =>
          void submit(event, "/provider-profiles", "Perfil salvo em rascunho.", {
            provider: "ollama",
            scope: "tenant",
          })
        }
      >
        <h4>Modelo local de IA</h4>
        <label>
          Nome do modelo Ollama
          <input name="model" maxLength={120} required />
        </label>
        <button disabled={busy}>Criar perfil</button>
      </form>
      <form
        onSubmit={(event) =>
          void submit(event, "/installations", "Instalação salva desativada.")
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
          Credencial da instalação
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
      {status && <p role="status">{status}</p>}
      {error && <p role="alert">{error}</p>}
    </section>
  );
}
