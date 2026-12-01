import { useEffect, useState, type FormEvent } from "react";

type Request = <T>(
  path: string,
  method?: string,
  data?: Record<string, unknown>,
) => Promise<T>;

export type Client = {
  id: string;
  name: string;
  expires_at: string;
  revoked_at: string | null;
};

export function ServiceAdministration({
  request,
  onClients,
}: {
  request: Request;
  onClients: (clients: Client[]) => void;
}) {
  const [clients, setClients] = useState<Client[]>();
  const [issued, setIssued] = useState<{ id: string; key: string }>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void request<Client[]>("/service-clients").then(
      (items) => {
        if (active) {
          setClients(items);
          onClients(items);
        }
      },
      () => {
        if (active) setClients(undefined);
      },
    );
    return () => {
      active = false;
    };
  }, [request, onClients]);

  async function change(
    path: string,
    method: "POST" | "DELETE",
    body?: Record<string, unknown>,
  ) {
    setBusy(true);
    setError(false);
    setIssued(undefined);
    try {
      const result = await request<{ id: string; key?: string }>(
        path,
        method,
        body,
      );
      if (result.key) setIssued({ id: result.id, key: result.key });
      const updated = await request<Client[]>("/service-clients");
      setClients(updated);
      onClients(updated);
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }

  function create(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const date = new Date(String(fields.get("expiresAt")));
    if (!Number.isFinite(date.valueOf())) {
      setError(true);
      return;
    }
    void change("/service-clients", "POST", {
      name: fields.get("name"),
      expiresAt: date.toISOString(),
    });
  }

  if (!clients) return null;
  return (
    <section aria-label="Credenciais de serviço">
      <h3>Credenciais de serviço</h3>
      <form onSubmit={create}>
        <label>
          Nome <input name="name" required maxLength={160} />
        </label>
        <label>
          Expiração <input name="expiresAt" type="datetime-local" required />
        </label>
        <button disabled={busy}>Criar credencial</button>
      </form>
      {error && <p role="alert">Não foi possível alterar a credencial.</p>}
      {issued && (
        <section aria-label="Credencial emitida">
          <p>
            ID do cliente <code>{issued.id}</code>
          </p>
          <label>
            Copie a chave agora. Ela só é exibida nesta operação.
            <input type="password" readOnly value={issued.key} />
          </label>
          <button
            type="button"
            onClick={() => {
              void navigator.clipboard
                .writeText(issued.key)
                .catch(() => setError(true));
            }}
          >
            Copiar chave
          </button>
          <button type="button" onClick={() => setIssued(undefined)}>
            Fechar credencial
          </button>
        </section>
      )}
      <ul>
        {clients.map((client) => (
          <li key={client.id}>
            {client.name} · vence em{" "}
            {new Date(client.expires_at).toLocaleString("pt-BR")}
            {client.revoked_at ? (
              " · Revogada"
            ) : (
              <>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm("Substituir a chave desta credencial?"))
                      void change(
                        "/service-clients/" + client.id + "/rotate",
                        "POST",
                      );
                  }}
                >
                  Rotacionar
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (window.confirm("Revogar esta credencial?"))
                      void change("/service-clients/" + client.id, "DELETE");
                  }}
                >
                  Revogar
                </button>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
