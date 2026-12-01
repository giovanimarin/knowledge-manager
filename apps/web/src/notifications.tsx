import { useEffect, useState } from "react";

type Notification = {
  id: string;
  category: string;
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

type Load = (path: string, method?: string) => Promise<unknown>;

export function Notifications({ request }: { request: Load }) {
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
            <strong>{labels[item.category] ?? "Notificação"}</strong>{" "}
            <time dateTime={item.created_at}>
              {new Intl.DateTimeFormat("pt-BR", {
                dateStyle: "short",
                timeStyle: "short",
              }).format(new Date(item.created_at))}
            </time>{" "}
            {item.critical && <span>Crítica </span>}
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
