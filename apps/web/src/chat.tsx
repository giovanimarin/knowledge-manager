import { MessageCircle, Paperclip, Plus, Search, Send } from "lucide-react";
import {
  AnswerFeedback,
  ChatAnswer,
  type Answer,
  type Citation,
  type Line,
} from "./chat-answer";
import { SendQuestion, type QuestionState } from "./questions";
import { openOriginal } from "./sources";
import { ContextRail } from "./context-rail";
import "./chat-layout.css";
import { useEffect, useRef, useState, type FormEvent } from "react";

type Turn = {
  id: string;
  parentId: string | null;
  message: string;
  state: string;
  scope: string | null;
  answer: Answer | null;
  feedback?: string | null;
  sent?: QuestionState;
};
type Conversation = {
  id: string;
  title: string;
  favorite: boolean;
  archived: boolean;
  classification?: string;
  shared?: boolean;
  turns?: Turn[];
  previous?: string | null;
};
type Event = { seq: number; type: string; data: unknown };

function auth(token: string) {
  return { Authorization: "Bearer " + token };
}

async function call<T>(
  token: string,
  path: string,
  method = "GET",
  body?: object,
  key?: string,
): Promise<T> {
  const response = await fetch("/v1" + path, {
    method,
    headers: {
      ...auth(token),
      ...(body ? { "Content-Type": "application/json" } : {}),
      ...(key ? { "Idempotency-Key": key } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok)
    throw new Error(
      "A operação foi recusada. Verifique seu acesso e tente novamente.",
    );
  return response.json() as Promise<T>;
}

async function replay(
  token: string,
  turn: string,
  signal: AbortSignal,
  receive: (event: Event) => void,
) {
  let cursor = 0;
  let failures = 0;
  // Each connection is short. A local model can take longer than one of them.
  const deadline = Date.now() + 5 * 60000;
  while (failures < 8 && Date.now() < deadline && !signal.aborted) {
    try {
      const response = await fetch("/v1/turns/" + turn + "/events", {
        headers: { ...auth(token), "Last-Event-ID": String(cursor) },
        signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
      });
      if ([401, 403, 404].includes(response.status)) {
        receive({ seq: cursor, type: "revoked", data: {} });
        return;
      }
      if (!response.body || !response.ok)
        throw new Error("Stream indisponível");
      failures = 0;
      const reader = response.body.getReader();
      const decoder = new TextDecoder();
      let pending = "";
      try {
        while (!signal.aborted) {
          const { done, value } = await reader.read();
          if (done) break;
          pending += decoder.decode(value, { stream: true });
          let breakAt = pending.indexOf("\n\n");
          while (breakAt >= 0) {
            const raw = pending.slice(0, breakAt);
            pending = pending.slice(breakAt + 2);
            if (raw.startsWith("event: revoked")) {
              receive({ seq: cursor, type: "revoked", data: {} });
              return;
            }
            const data = raw
              .split("\n")
              .find((line) => line.startsWith("data: "));
            if (data) {
              const event = JSON.parse(data.slice(6)) as Event;
              if (event.seq > cursor) {
                cursor = event.seq;
                receive(event);
                if (["completed", "cancelled", "error"].includes(event.type))
                  return;
              }
            }
            breakAt = pending.indexOf("\n\n");
          }
        }
      } finally {
        await reader.cancel().catch(() => {});
      }
    } catch {
      if (signal.aborted) return;
      failures++;
    }
    await new Promise((resolve) => setTimeout(resolve, 400));
  }
  if (!signal.aborted) receive({ seq: cursor, type: "disconnected", data: {} });
}

const mime: Record<string, string> = {
  txt: "text/plain",
  md: "text/markdown",
  csv: "text/csv",
  pdf: "application/pdf",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
};

export function ChatWeb({
  token,
  onOpenDocument,
}: {
  token: string;
  onOpenDocument: (page: string) => void;
}) {
  const [items, setItems] = useState<Conversation[]>([]);
  const [selected, setSelected] = useState<Conversation>();
  const [filter, setFilter] = useState("");
  const [archived, setArchived] = useState(false);
  const [message, setMessage] = useState("");
  const [scope, setScope] = useState("");
  const [spaces, setSpaces] = useState<{ id: string; title: string }[]>([]);
  const [mode, setMode] = useState("hybrid");
  const [modelRevision, setModelRevision] = useState("");
  const [answerMode, setAnswerMode] = useState<"corporate" | "general">(
    "corporate",
  );
  const [showGeneral, setShowGeneral] = useState(false);
  const [models, setModels] = useState<
    { id: string; model: string; provider: string; allows_general?: boolean }[]
  >([]);
  const [branch, setBranch] = useState<Turn>();
  const [active, setActive] = useState<string>();
  const [draft, setDraft] = useState<Line[]>([]);
  const [citation, setCitation] = useState<{
    turn: string;
    source: Citation;
  }>();
  const [proposal, setProposal] = useState<{
    turnId: string;
    content: string;
  }>();
  const [draftTitle, setDraftTitle] = useState("");
  const [files, setFiles] = useState<File[]>([]);
  const [alert, setAlert] = useState("");
  const [status, setStatus] = useState("");
  const [recipient, setRecipient] = useState("");
  const [shares, setShares] = useState<{ id: string; recipient_id: string }[]>(
    [],
  );
  const [title, setTitle] = useState("");
  const [busy, setBusy] = useState(false);
  const stream = useRef<AbortController | null>(null);
  const current = useRef<string | undefined>(undefined);
  const pending = useRef<{
    conversation: string;
    message: string;
    body: object;
    key: string;
  } | null>(null);

  async function refreshList() {
    setItems(
      await call(
        token,
        "/conversations?" +
          new URLSearchParams({ q: filter, archived: String(archived) }),
      ),
    );
  }

  function watch(turn: string, conversation: string) {
    stream.current?.abort();
    const controller = new AbortController();
    stream.current = controller;
    setDraft([]);
    setShowGeneral(false);
    setActive(turn);
    setStatus(
      "Lendo os documentos e conferindo as fontes. Pode levar até um minuto.",
    );
    void replay(token, turn, controller.signal, (event) => {
      if (current.current !== conversation) return;
      if (event.type === "general") setShowGeneral(true);
      if (event.type === "delta")
        setDraft((lines) => [...lines, event.data as Line]);
      if (
        ["completed", "cancelled", "error", "revoked", "disconnected"].includes(
          event.type,
        )
      ) {
        setActive(undefined);
        setDraft([]);
        setStatus(event.type === "cancelled" ? "Geração cancelada." : "");
        if (event.type === "revoked") {
          setCitation(undefined);
          setSelected(
            (previous) =>
              previous && {
                ...previous,
                turns: (previous.turns ?? []).map((row) =>
                  row.id === turn
                    ? { ...row, answer: null, state: "unavailable" }
                    : row,
                ),
              },
          );
          setAlert("O acesso à resposta foi revogado.");
        }
        if (event.type === "error")
          setAlert(
            "A resposta não ficou pronta no tempo limite ou o modelo local falhou. Use Tentar novamente.",
          );
        if (event.type === "disconnected")
          setAlert("Conexão interrompida. Reabra a conversa para retomar.");
        if (event.type !== "disconnected" && event.type !== "revoked")
          void load(conversation, false).catch(() =>
            setAlert("Não foi possível atualizar o histórico."),
          );
      }
    });
  }

  async function load(conversation: string, resume = true, shared = false) {
    if (resume) {
      stream.current?.abort();
      setActive(undefined);
      setDraft([]);
      setCitation(undefined);
      setProposal(undefined);
      setBranch(undefined);
      setMessage("");
      setFiles([]);
      setShares([]);
      current.current = conversation;
    }
    const detail = await call<Conversation>(
      token,
      "/conversations/" + conversation + (shared ? "?shared=true" : ""),
    );
    if (current.current !== conversation) return;
    setSelected(detail);
    if (resume) {
      setTitle(detail.title);
      setScope(detail.turns?.at(-1)?.scope ?? "");
    }
    const queued = detail.turns?.findLast((turn) =>
      ["queued", "running"].includes(turn.state),
    );
    if (resume && queued && !shared) watch(queued.id, conversation);
  }

  async function act(operation: () => Promise<void>) {
    setBusy(true);
    setAlert("");
    try {
      await operation();
    } catch (error) {
      setAlert(error instanceof Error ? error.message : "Falha na operação.");
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    let live = true;
    void call<Conversation[]>(
      token,
      "/conversations?" +
        new URLSearchParams({ q: filter, archived: String(archived) }),
    )
      .then((rows) => {
        if (live) setItems(rows);
      })
      .catch(() => {
        if (live) setAlert("Não foi possível carregar as conversas.");
      });
    return () => {
      live = false;
    };
  }, [token, filter, archived]);

  useEffect(() => {
    let live = true;
    setModelRevision("");
    setAnswerMode("corporate");
    const path =
      "/knowledge/model-options" +
      (scope ? "?" + new URLSearchParams({ scope }) : "");
    void call<
      {
        id: string;
        model: string;
        provider: string;
        allows_general?: boolean;
      }[]
    >(token, path)
      .then((options) => {
        if (live) setModels(options);
      })
      .catch(() => {
        if (live) setModels([]);
      });
    return () => {
      live = false;
    };
  }, [token, scope]);

  useEffect(() => {
    void call<{ id: string; title: string }[]>(token, "/wiki/spaces")
      .then(setSpaces)
      .catch(() => setSpaces([]));
    const params = new URLSearchParams(location.search);
    const turn = params.get("turno");
    const shared = params.get("chat");
    let disposed = false;
    if (turn && /^[a-f0-9-]{36}$/i.test(turn)) {
      void call<{ conversationId: string }>(
        token,
        "/channels/turn-links/" + turn,
      )
        .then(({ conversationId }) => {
          if (!disposed) return load(conversationId);
        })
        .catch(() => {
          if (!disposed)
            setAlert("O link da conversa expirou ou está indisponível.");
        });
    } else if (shared && /^[a-f0-9-]{36}$/i.test(shared)) {
      void load(shared, true, true).catch(() =>
        setAlert("O compartilhamento não está disponível."),
      );
    }
    return () => {
      disposed = true;
      stream.current?.abort();
      current.current = undefined;
    };
    // A change of identity must discard any stream from the previous session.
  }, [token]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!selected || !message.trim()) return;
    await act(async () => {
      if (answerMode === "general" && files.length)
        throw new Error("Remova os anexos para usar o complemento geral.");
      const path = "/conversations/" + selected.id;
      let retry = pending.current;
      if (
        !retry ||
        retry.conversation !== selected.id ||
        retry.message !== message
      ) {
        const attachmentIds = [];
        for (const file of files) {
          if (file.size > 48000)
            throw new Error("Cada anexo deve ter até 48 KB.");
          const type = mime[file.name.split(".").at(-1)?.toLowerCase() ?? ""];
          if (!type)
            throw new Error("Escolha TXT, Markdown, CSV, PDF ou DOCX.");
          const bytes = new Uint8Array(await file.arrayBuffer());
          const fileResult = await call<{ id: string }>(
            token,
            path + "/attachments",
            "POST",
            {
              filename: file.name,
              contentType: type,
              data: btoa(
                Array.from(bytes, (byte) => String.fromCharCode(byte)).join(""),
              ),
            },
          );
          attachmentIds.push(fileResult.id);
        }
        const tail = selected.turns?.at(-1);
        retry = {
          conversation: selected.id,
          message,
          key: crypto.randomUUID(),
          body: {
            message: message.trim(),
            scope: scope || null,
            mode,
            answerMode,
            modelRevision:
              answerMode === "general" ? null : modelRevision || null,
            attachmentIds,
            branchFrom: branch?.parentId ?? (branch ? null : tail?.id),
          },
        };
        pending.current = retry;
      }
      const turn = await call<{ turnId: string }>(
        token,
        path + "/turns",
        "POST",
        retry.body,
        retry.key,
      );
      pending.current = null;
      setMessage("");
      setBranch(undefined);
      setFiles([]);
      await load(selected.id, false);
      watch(turn.turnId, selected.id);
      await refreshList();
    });
  }

  async function exportConversation(format: "markdown" | "pdf") {
    if (!selected) return;
    const job = await call<{ jobId: string }>(
      token,
      "/conversations/" + selected.id + "/exports",
      "POST",
      { format },
    );
    let file: { filename: string; data: string } | undefined;
    for (let attempt = 0; attempt < 24; attempt++) {
      const row = await call<{
        state: string;
        filename?: string;
        data?: string;
      }>(token, "/conversation-exports/" + job.jobId);
      if (row.state === "error") break;
      if (row.state === "ready" && row.filename && row.data) {
        file = { filename: row.filename, data: row.data };
        break;
      }
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    if (!file)
      throw new Error("A exportação não ficou disponível. Tente novamente.");
    const bytes = Uint8Array.from(atob(file.data), (value) =>
      value.charCodeAt(0),
    );
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([bytes], {
        type: format === "pdf" ? "application/pdf" : "text/markdown",
      }),
    );
    link.download = file.filename;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }

  function cite(turn: string, source: Citation) {
    void act(async () => {
      setCitation(undefined);
      if (
        source.changed ||
        source.href.startsWith("/v1/knowledge/documents/")
      ) {
        // The server released this version together with the answer.
        setCitation({ turn, source });
        return;
      }
      if (
        !/^\/v1\/knowledge\/citations\/[a-f0-9-]{36}\/[a-f0-9-]{36}\/[a-f0-9]{64}$/i.test(
          source.href,
        )
      )
        throw new Error("Referência inválida.");
      setCitation({
        turn,
        source: await call<Citation>(token, source.href.slice(3)),
      });
    });
  }

  function begin() {
    return act(async () => {
      const row = await call<Conversation>(token, "/conversations", "POST", {});
      await load(row.id);
      await refreshList();
    });
  }

  return (
    <section aria-labelledby="chat-title" className="chat">
      <h2 id="chat-title" className="km-visually-hidden">
        Chat com o conhecimento
      </h2>
      <div className="chat-grid">
        <ContextRail title="Histórico de conversas">
          <button disabled={busy} onClick={() => void begin()}>
            <Plus size={16} aria-hidden="true" /> Nova conversa
          </button>
          <label>
            <span className="km-search-label">
              <Search size={14} aria-hidden="true" /> Buscar conversas
            </span>{" "}
            <input
              value={filter}
              onChange={(event) => setFilter(event.currentTarget.value)}
            />
          </label>
          <label>
            <input
              type="checkbox"
              checked={archived}
              onChange={(event) => setArchived(event.currentTarget.checked)}
            />{" "}
            Arquivadas
          </label>
          {!items.length && <p>Nenhuma conversa neste filtro.</p>}
          <ul>
            {items.map((row) => (
              <li key={row.id}>
                <button
                  aria-current={selected?.id === row.id ? "true" : undefined}
                  onClick={() => void act(() => load(row.id))}
                >
                  {row.favorite ? "★ " : ""}
                  {row.title}
                </button>
              </li>
            ))}
          </ul>
        </ContextRail>
        <div className="chat-content">
          <nav className="km-breadcrumb" aria-label="Localização">
            <span>Chat</span>
            {selected && (
              <>
                <span aria-hidden="true">/</span>
                <span aria-current="page">{selected.title}</span>
              </>
            )}
          </nav>
          {alert && <p role="alert">{alert}</p>}
          <p
            role="status"
            aria-live="polite"
            className={busy || active ? "km-processing" : undefined}
          >
            {status || (busy || active ? "Processando…" : "")}
          </p>
          {!selected ? (
            <div className="km-module-empty">
              <MessageCircle size={26} aria-hidden="true" />
              <strong>Inicie uma conversa</strong>
              <p>
                Pergunte com suas palavras. A resposta mostra de onde veio cada
                informação.
              </p>
              <button
                type="button"
                className="km-primary-action"
                disabled={busy}
                onClick={() => void begin()}
              >
                Fazer uma pergunta
              </button>
            </div>
          ) : (
            <>
              <h3>{selected.title}</h3>
              {!selected.shared && (
                <details>
                  <summary>Organizar e compartilhar</summary>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void act(async () => {
                        await call(
                          token,
                          "/conversations/" + selected.id,
                          "PATCH",
                          { title },
                        );
                        await load(selected.id, false);
                        await refreshList();
                      });
                    }}
                  >
                    <label>
                      Título{" "}
                      <input
                        maxLength={120}
                        value={title}
                        onChange={(event) =>
                          setTitle(event.currentTarget.value)
                        }
                      />
                    </label>
                    <button disabled={busy}>Salvar título</button>
                  </form>
                  <div className="chat-actions">
                    {[
                      [
                        "favorite",
                        !selected.favorite,
                        selected.favorite ? "Desfavoritar" : "Favoritar",
                      ],
                      [
                        "archived",
                        !selected.archived,
                        selected.archived ? "Desarquivar" : "Arquivar",
                      ],
                    ].map(([field, value, label]) => (
                      <button
                        key={String(field)}
                        disabled={busy}
                        onClick={() =>
                          void act(async () => {
                            await call(
                              token,
                              "/conversations/" + selected.id,
                              "PATCH",
                              { [String(field)]: value },
                            );
                            await load(selected.id, false);
                            await refreshList();
                          })
                        }
                      >
                        {label}
                      </button>
                    ))}
                    <button
                      disabled={busy}
                      onClick={() => {
                        if (!window.confirm("Excluir esta conversa?")) return;
                        void act(async () => {
                          await call(
                            token,
                            "/conversations/" + selected.id,
                            "DELETE",
                          );
                          stream.current?.abort();
                          current.current = undefined;
                          setSelected(undefined);
                          setActive(undefined);
                          await refreshList();
                        });
                      }}
                    >
                      Excluir
                    </button>
                  </div>
                  <label>
                    Classificação{" "}
                    <select
                      value={selected.classification ?? "restricted"}
                      onChange={(event) => {
                        const classification = event.currentTarget.value;
                        void act(async () => {
                          await call(
                            token,
                            "/conversations/" + selected.id,
                            "PATCH",
                            { classification },
                          );
                          await load(selected.id, false);
                        });
                      }}
                    >
                      <option value="restricted">Restrita</option>
                      <option value="confidential">Confidencial</option>
                      <option value="internal">Interna</option>
                    </select>
                  </label>
                  {selected.classification === "internal" && (
                    <>
                      <form
                        onSubmit={(event) => {
                          event.preventDefault();
                          void act(async () => {
                            await call(
                              token,
                              "/conversations/" + selected.id + "/shares",
                              "POST",
                              { recipientId: recipient },
                            );
                            setRecipient("");
                            setShares(
                              await call(
                                token,
                                "/conversations/" + selected.id + "/shares",
                              ),
                            );
                            setStatus("Acesso concedido ao destinatário.");
                          });
                        }}
                      >
                        <label>
                          Identificador do destinatário{" "}
                          <input
                            value={recipient}
                            onChange={(event) =>
                              setRecipient(event.currentTarget.value)
                            }
                            required
                          />
                        </label>
                        <button disabled={busy}>Compartilhar</button>
                      </form>
                      <div className="chat-actions">
                        <button
                          onClick={() =>
                            void act(async () => {
                              setShares(
                                await call(
                                  token,
                                  "/conversations/" + selected.id + "/shares",
                                ),
                              );
                            })
                          }
                        >
                          Ver acessos
                        </button>
                        <button
                          onClick={() =>
                            void act(async () => {
                              const link = new URL(location.href);
                              link.searchParams.set("chat", selected.id);
                              await navigator.clipboard.writeText(link.href);
                              setStatus("Link copiado.");
                            })
                          }
                        >
                          Copiar link
                        </button>
                        <button
                          onClick={() =>
                            void act(() => exportConversation("markdown"))
                          }
                        >
                          Exportar Markdown
                        </button>
                        <button
                          onClick={() =>
                            void act(() => exportConversation("pdf"))
                          }
                        >
                          Exportar PDF
                        </button>
                      </div>
                      {shares.map((share) => (
                        <p key={share.id}>
                          {share.recipient_id}{" "}
                          <button
                            onClick={() =>
                              void act(async () => {
                                await call(
                                  token,
                                  "/shares/" + share.id,
                                  "DELETE",
                                );
                                setShares((rows) =>
                                  rows.filter((row) => row.id !== share.id),
                                );
                              })
                            }
                          >
                            Revogar acesso
                          </button>
                        </p>
                      ))}
                    </>
                  )}
                </details>
              )}
              {selected.previous && (
                <button
                  onClick={() =>
                    void act(async () => {
                      const older = await call<Conversation>(
                        token,
                        "/conversations/" +
                          selected.id +
                          "?" +
                          new URLSearchParams({ before: selected.previous! }),
                      );
                      setSelected((snapshot) =>
                        snapshot?.id === selected.id
                          ? {
                              ...snapshot,
                              previous: older.previous ?? null,
                              turns: [
                                ...(older.turns ?? []),
                                ...(snapshot.turns ?? []),
                              ],
                            }
                          : snapshot,
                      );
                    })
                  }
                >
                  Carregar mensagens anteriores
                </button>
              )}
              <ol className="chat-turns" aria-label="Mensagens">
                {selected.turns?.map((turn) => (
                  <li key={turn.id}>
                    <p>
                      <strong>Você</strong> {turn.message}
                    </p>
                    {turn.parentId && <small>Continuação ou ramificação</small>}
                    {turn.answer ? (
                      <ChatAnswer
                        token={token}
                        onSettled={() => void act(() => load(selected.id))}
                        answer={turn.answer}
                        opened={
                          citation?.turn === turn.id
                            ? citation.source
                            : undefined
                        }
                        onCite={(source) => cite(turn.id, source)}
                        onClose={() => setCitation(undefined)}
                        onOpenDocument={onOpenDocument}
                        onOpenOriginal={(page, version) =>
                          void openOriginal(token, page, version).catch(() =>
                            setAlert(
                              "Não foi possível abrir o arquivo original.",
                            ),
                          )
                        }
                      />
                    ) : turn.state === "unavailable" ? (
                      <p>Resposta indisponível.</p>
                    ) : turn.state === "error" ? (
                      <p>Falha na resposta.</p>
                    ) : turn.state === "cancelled" ? (
                      <p>Geração cancelada.</p>
                    ) : (
                      <p>Resposta pendente.</p>
                    )}
                    {!selected.shared && (
                      <div className="chat-actions">
                        <button
                          disabled={!!active}
                          onClick={() => {
                            pending.current = null;
                            setBranch(turn);
                            setScope(turn.scope ?? "");
                            setMessage(turn.message);
                          }}
                        >
                          {["error", "cancelled"].includes(turn.state)
                            ? "Tentar novamente"
                            : "Editar em novo ramo"}
                        </button>
                        {turn.answer?.citations.length ? (
                          <button
                            onClick={() =>
                              void act(async () => {
                                const value = await call<{ content: string }>(
                                  token,
                                  "/turns/" + turn.id + "/draft-proposals",
                                  "POST",
                                  {},
                                );
                                setProposal({
                                  turnId: turn.id,
                                  content: value.content,
                                });
                                setDraftTitle("");
                              })
                            }
                          >
                            Propor rascunho
                          </button>
                        ) : null}
                        {turn.state === "completed" && (
                          <AnswerFeedback
                            value={turn.feedback ?? null}
                            disabled={busy}
                            onRate={(value) =>
                              void act(async () => {
                                await call(
                                  token,
                                  "/turns/" + turn.id + "/feedback",
                                  "POST",
                                  { value },
                                );
                                setSelected(
                                  (previous) =>
                                    previous && {
                                      ...previous,
                                      turns: (previous.turns ?? []).map(
                                        (row) =>
                                          row.id === turn.id
                                            ? { ...row, feedback: value }
                                            : row,
                                      ),
                                    },
                                );
                                setStatus("Avaliação registrada.");
                              })
                            }
                          />
                        )}
                        {turn.state === "completed" &&
                          (turn.sent ||
                            turn.answer?.state === "abstained" ||
                            turn.feedback === "unhelpful") && (
                            <SendQuestion
                              token={token}
                              turn={turn.id}
                              state={turn.sent}
                              onSent={() =>
                                void act(async () => {
                                  await load(selected.id);
                                  setStatus("Pergunta enviada.");
                                })
                              }
                            />
                          )}
                      </div>
                    )}
                  </li>
                ))}
              </ol>
              {!!draft.length && (
                <div aria-label="Resposta em andamento" aria-live="polite">
                  {showGeneral && <strong>Complemento geral</strong>}
                  {draft.map((line, index) => (
                    <p key={index}>{line.text}</p>
                  ))}
                </div>
              )}
              {proposal && (
                <form
                  aria-label="Proposta de rascunho"
                  onSubmit={(event) => {
                    event.preventDefault();
                    void act(async () => {
                      await call(
                        token,
                        "/turns/" + proposal.turnId + "/draft-proposals",
                        "POST",
                        { confirm: true, title: draftTitle },
                      );
                      setProposal(undefined);
                      setStatus("Rascunho criado sob a página de origem.");
                    });
                  }}
                >
                  <p>Proposta restrita</p>
                  <blockquote>{proposal.content}</blockquote>
                  <label>
                    Título do rascunho{" "}
                    <input
                      required
                      maxLength={120}
                      value={draftTitle}
                      onChange={(event) =>
                        setDraftTitle(event.currentTarget.value)
                      }
                    />
                  </label>
                  <button disabled={busy}>Confirmar rascunho</button>
                  <button type="button" onClick={() => setProposal(undefined)}>
                    Fechar proposta
                  </button>
                </form>
              )}
              {!selected.shared && (
                <form
                  onSubmit={(event) => void submit(event)}
                  className="chat-compose"
                >
                  {branch && (
                    <p>
                      Nova versão da pergunta{" "}
                      <button
                        type="button"
                        onClick={() => {
                          pending.current = null;
                          setBranch(undefined);
                          setMessage("");
                        }}
                      >
                        Sair do ramo
                      </button>
                    </p>
                  )}
                  <label>
                    <span className="km-visually-hidden">Mensagem</span>
                    <textarea
                      rows={2}
                      placeholder="Pergunte sobre o conhecimento da empresa"
                      value={message}
                      maxLength={1000}
                      onChange={(event) => {
                        pending.current = null;
                        setMessage(event.currentTarget.value);
                      }}
                      required
                    />
                  </label>
                  <div className="km-composer-actions">
                    <details className="km-composer-options">
                      <summary>Onde procurar</summary>
                      <div className="km-composer-menu">
                        <label>
                          Espaço{" "}
                          <select
                            value={scope}
                            onChange={(event) => {
                              pending.current = null;
                              setScope(event.currentTarget.value);
                            }}
                          >
                            <option value="">
                              Todos os espaços autorizados
                            </option>
                            {spaces.map((space) => (
                              <option key={space.id} value={space.id}>
                                {space.title}
                              </option>
                            ))}
                          </select>
                        </label>
                        <details>
                          <summary>Avançado</summary>
                          {models.some((model) => model.allows_general) && (
                            <label>
                              <input
                                type="checkbox"
                                checked={answerMode === "general"}
                                onChange={(event) => {
                                  pending.current = null;
                                  setAnswerMode(
                                    event.currentTarget.checked
                                      ? "general"
                                      : "corporate",
                                  );
                                }}
                              />{" "}
                              Complemento geral local
                            </label>
                          )}

                          {models.length > 0 && (
                            <label>
                              Modelo{" "}
                              <select
                                value={modelRevision}
                                onChange={(event) => {
                                  pending.current = null;
                                  setModelRevision(event.currentTarget.value);
                                }}
                              >
                                <option value="">Padrão do escopo</option>
                                {models.map((model) => (
                                  <option key={model.id} value={model.id}>
                                    {model.model} ({model.provider})
                                  </option>
                                ))}
                              </select>
                            </label>
                          )}

                          <label>
                            Modo de busca{" "}
                            <select
                              value={mode}
                              onChange={(event) => {
                                pending.current = null;
                                setMode(event.currentTarget.value);
                              }}
                            >
                              <option value="hybrid">
                                Palavras e significado
                              </option>
                              <option value="lexical">Só palavras</option>
                              <option value="semantic">Só significado</option>
                            </select>
                          </label>
                        </details>
                      </div>
                    </details>
                    <label className="km-attachment-action">
                      <Paperclip size={16} aria-hidden="true" />
                      Anexar arquivo
                      <input
                        className="km-visually-hidden"
                        type="file"
                        accept=".txt,.md,.csv,.pdf,.docx"
                        multiple
                        onChange={(event) => {
                          pending.current = null;
                          setFiles(
                            Array.from(event.currentTarget.files ?? []).slice(
                              0,
                              3,
                            ),
                          );
                        }}
                      />
                    </label>
                    {!!files.length && (
                      <p>{files.map((file) => file.name).join(", ")}</p>
                    )}
                    <button
                      className="km-composer-send"
                      disabled={busy || !!active || !message.trim()}
                    >
                      <Send size={16} aria-hidden="true" /> Enviar mensagem
                    </button>
                    {active && (
                      <button
                        type="button"
                        onClick={() =>
                          void act(async () => {
                            await call(
                              token,
                              "/turns/" + active + "/generation",
                              "DELETE",
                            );
                          })
                        }
                      >
                        Cancelar geração
                      </button>
                    )}
                  </div>
                </form>
              )}
            </>
          )}
        </div>
      </div>
    </section>
  );
}
