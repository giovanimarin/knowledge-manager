import { useEffect, useState } from "react";

type Notification = {
  id: string;
  category: string;
  about?: string | null;
  critical: boolean;
  created_at: string;
  read_at: string | null;
};

const labels: Record<string, string> = {
  approval: "Aprovação",
  publication: "Publicação",
  review: "Revisão",
  expiration: "Vencimento",
  mention: "Menção",
  followed: "Documento acompanhado",
  responsibility: "Responsabilidade",
  gap: "Lacuna de conhecimento",
  sync: "Sincronização",
  security: "Novo acesso à sua conta",
  budget: "Orçamento",
};

// What happened to a question, in the words of who receives the notice.
const questions: Record<string, string> = {
  "gap-assigned": "Uma pergunta sem resposta espera por você",
  "gap-approval": "Uma resposta espera a sua aprovação",
  "gap-returned": "Sua resposta voltou com um pedido de ajuste",
  "gap-answered": "Uma pergunta que você enviou foi respondida",
  "gap-dismissed": "Uma pergunta que você enviou foi encerrada",
  "file-ready": "Um arquivo que você enviou já está disponível na base",
  "file-failed": "Um arquivo que você enviou não pôde ser preparado",
  "backup-failed": "O backup falhou. Veja o motivo em Plataforma",
  "backup-late":
    "Não há backup novo no prazo da agenda. Veja a situação em Plataforma",
};

type Load = (path: string, method?: string) => Promise<unknown>;

export function Notifications({
  request,
  onQuestions,
}: {
  request: Load;
  onQuestions: () => void;
}) {
  const [items, setItems] = useState<Notification[]>([]);
  const [state, setState] = useState<"loading" | "ready" | "error">("loading");
  const [retry, setRetry] = useState(0);
  const [pending, setPending] = useState<string | null>(null);
  const [markError, setMarkError] = useState(false);

  useEffect(() => {
    let disposed = false;
    void request("/notifications").then(
      (result) => {
        if (disposed) return;
        setItems(result as Notification[]);
        setState("ready");
      },
      () => {
        if (!disposed) setState("error");
      },
    );
    return () => {
      disposed = true;
    };
  }, [request, retry]);

  async function mark(item: Notification) {
    setPending(item.id);
    setMarkError(false);
    try {
      const result = (await request(
        `/notifications/${item.id}`,
        "PATCH",
      )) as Pick<Notification, "read_at">;
      setItems((previous) =>
        previous.map((row) =>
          row.id === item.id ? { ...row, read_at: result.read_at } : row,
        ),
      );
    } catch {
      setMarkError(true);
    } finally {
      setPending(null);
    }
  }

  return (
    <section aria-labelledby="notification-heading">
      <h2 id="notification-heading">Notificações</h2>
      {state === "loading" && <p role="status">Carregando notificações…</p>}
      {state === "error" && (
        <div role="alert">
          <p>Não foi possível carregar as notificações.</p>
          <button
            onClick={() => {
              setState("loading");
              setRetry((value) => value + 1);
            }}
          >
            Tentar novamente
          </button>
        </div>
      )}
      {markError && <p role="alert">Não foi possível marcar como lida.</p>}
      {state === "ready" && items.length === 0 && (
        <p>Você não tem notificações.</p>
      )}
      <ul>
        {items.map((item) => (
          <li key={item.id}>
            <strong>
              {questions[item.about ?? ""] ??
                labels[item.category] ??
                "Notificação"}
            </strong>{" "}
            <time dateTime={item.created_at}>
              {new Intl.DateTimeFormat("pt-BR", {
                dateStyle: "short",
                timeStyle: "short",
              }).format(new Date(item.created_at))}
            </time>{" "}
            {item.critical && <span>Crítica </span>}
            {item.about?.startsWith("gap-") && (
              <button type="button" onClick={onQuestions}>
                Abrir perguntas
              </button>
            )}{" "}
            {item.read_at ? (
              <span>Lida</span>
            ) : (
              <button
                disabled={pending !== null}
                onClick={() => void mark(item)}
              >
                {pending === item.id ? "Salvando…" : "Marcar como lida"}
              </button>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

type Preference = { category: string; enabled: boolean; cadence: string };
export function NotificationPreferences({
  request,
}: {
  request: <T>(
    path: string,
    method?: string,
    data?: Record<string, unknown>,
  ) => Promise<T>;
}) {
  const [rows, setRows] = useState<Preference[]>();
  const [category, setCategory] = useState("publication");
  const [attempt, setAttempt] = useState(0);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let active = true;
    void request<Preference[]>("/notification-preferences").then(
      (result) => {
        if (active) setRows(result);
      },
      () => {
        if (active) setError("Não foi possível carregar suas preferências.");
      },
    );
    return () => {
      active = false;
    };
  }, [request, attempt]);
  const current = rows?.find((item) => item.category === category);
  return (
    <>
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
      {!rows &&
        (error ? (
          <button
            type="button"
            onClick={() => {
              setError("");
              setAttempt(attempt + 1);
            }}
          >
            Tentar novamente
          </button>
        ) : (
          <p className="km-skeleton" role="status">
            Carregando preferências…
          </p>
        ))}
      {rows && (
        <form
          key={
            category + ":" + String(current?.enabled) + ":" + current?.cadence
          }
          onSubmit={(event) => {
            event.preventDefault();
            const fields = new FormData(event.currentTarget);
            setBusy(true);
            setError("");
            setStatus("");
            void request<Preference>(
              "/notification-preferences/" + category,
              "PUT",
              {
                enabled: fields.has("enabled"),
                cadence: fields.get("cadence"),
              },
            )
              .then(
                (saved) => {
                  setRows((previous) => [
                    ...(previous ?? []).filter(
                      (item) => item.category !== category,
                    ),
                    saved,
                  ]);
                  setStatus("Preferência salva.");
                },
                () =>
                  setError(
                    "Não foi possível salvar. Confira o acesso e tente novamente.",
                  ),
              )
              .finally(() => setBusy(false));
          }}
        >
          <label>
            Tipo de aviso{" "}
            <select
              value={category}
              disabled={busy}
              onChange={(event) => {
                setCategory(event.currentTarget.value);
                setStatus("");
                setError("");
              }}
            >
              {Object.entries(labels).map(([id, label]) => (
                <option value={id} key={id}>
                  {label}
                </option>
              ))}
            </select>
          </label>
          {!current && <p>Você ainda não personalizou este tipo de aviso.</p>}
          <label>
            <input
              name="enabled"
              type="checkbox"
              defaultChecked={current?.enabled ?? true}
              disabled={busy}
            />{" "}
            Receber avisos
          </label>
          <label>
            Frequência{" "}
            <select
              name="cadence"
              aria-label="Frequência"
              defaultValue={current?.cadence ?? "immediate"}
              disabled={busy}
            >
              <option value="immediate">Imediata</option>
              <option value="daily">Diária</option>
              <option value="weekly">Semanal</option>
            </select>
          </label>
          <button className="km-primary-action" disabled={busy}>
            Salvar preferência
          </button>
        </form>
      )}
    </>
  );
}
