import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { ActionDrawer } from "./action-drawer";
import { moment } from "./document-history";
import { ActionButton } from "./module-experience";
import { refusal } from "./problem";
import { request } from "./step-up";

export type QuestionState = "open" | "answered" | "dismissed";

async function send<T>(
  token: string,
  path: string,
  method = "GET",
  body?: object,
) {
  const response = await request(
    "/v1/gaps" + path,
    {
      method,
      headers: {
        Authorization: "Bearer " + token,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
    // Sending compares the question with the ones already waiting.
    45000,
  );
  if (!response.ok) throw await refusal(response);
  return (await response.json()) as T;
}

const sentStates: Record<QuestionState, string> = {
  open: "Enviada. Aguarda a resposta de quem conhece o assunto.",
  answered: "Respondida. Pergunte de novo no Chat para ver com a fonte.",
  dismissed: "Encerrada sem resposta.",
};

// Offered when the chat had no answer or the person found it of little use.
export function SendQuestion({
  token,
  turn,
  state,
  onSent,
}: {
  token: string;
  turn: string;
  state?: QuestionState | undefined;
  onSent: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [destination, setDestination] = useState<{
    question: string;
    spaceId: string | null;
    spaces: { id: string; title: string }[];
  }>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    if (!open) return;
    let active = true;
    setProblem("");
    setDestination(undefined);
    void send<NonNullable<typeof destination>>(
      token,
      "/destination?turn=" + turn,
    ).then(
      (result) => {
        if (active) setDestination(result);
      },
      (error: Error) => {
        if (active) setProblem(error.message);
      },
    );
    return () => {
      active = false;
    };
  }, [open, token, turn]);

  if (state)
    return (
      <p className="chat-question-sent" role="status">
        {sentStates[state]}
      </p>
    );

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { question, spaceId } = Object.fromEntries(
      new FormData(event.currentTarget),
    );
    setBusy(true);
    setProblem("");
    try {
      await send(token, "", "POST", { turnId: turn, question, spaceId });
      setOpen(false);
      onSent();
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Enviar a quem conhece o assunto
      </button>
      {open && (
        <ActionDrawer
          title="Enviar a quem conhece o assunto"
          onClose={() => setOpen(false)}
        >
          {problem && <p role="alert">{problem}</p>}
          {!destination ? (
            !problem && <p role="status">Carregando…</p>
          ) : !destination.spaces.length ? (
            <p>
              Você ainda não tem acesso a nenhum espaço. Peça a quem administra
              a organização.
            </p>
          ) : (
            <form className="km-question-form" onSubmit={submit}>
              <label>
                Pergunta
                <textarea
                  name="question"
                  required
                  maxLength={500}
                  rows={3}
                  defaultValue={destination.question}
                />
              </label>
              <label>
                Espaço do assunto
                <select
                  name="spaceId"
                  defaultValue={destination.spaceId ?? undefined}
                >
                  {destination.spaces.map(({ id, title }) => (
                    <option key={id} value={id}>
                      {title}
                    </option>
                  ))}
                </select>
              </label>
              <p>
                Só este texto é enviado, sem o seu nome. A conversa continua
                particular. Tire nomes e dados pessoais que não sejam
                necessários.
              </p>
              <ActionButton
                kind="primary"
                className="km-primary-action"
                type="submit"
                disabled={busy}
              >
                {busy ? "Enviando…" : "Enviar pergunta"}
              </ActionButton>
            </form>
          )}
        </ActionDrawer>
      )}
    </>
  );
}

type Waiting = {
  id: string;
  state: "open" | "review" | "returned";
  question: string;
  questions: { id: string; content: string }[];
  people: number;
  spaceId: string;
  space: string;
  assignee: string | null;
  assignedToMe: boolean;
  mayAnswer: boolean;
  mayDecide: boolean;
  needsAnother?: boolean;
  note?: string;
  draft?: { pageId: string; title: string; content: string; revision: number };
};
type Sent = {
  id: string;
  question: string;
  sentAt: string;
  state: QuestionState;
  pageId?: string;
  hidden?: boolean;
  note?: string;
};
type Overview = { queue: Waiting[]; sent: Sent[] };
type Task = "answer" | "return" | "forward" | "dismiss" | "merge";

const waitingStates = {
  open: "Sem resposta",
  review: "Aguarda aprovação",
  returned: "Devolvida para ajuste",
};
const tasks: Record<Task, string> = {
  answer: "Responder",
  return: "Devolver para ajuste",
  forward: "Encaminhar",
  dismiss: "Encerrar sem resposta",
  merge: "Juntar a outra pergunta",
};

function TaskForm({
  token,
  task,
  gap,
  others,
  busy,
  onSubmit,
}: {
  token: string;
  task: Task;
  gap: Waiting;
  others: Waiting[];
  busy: boolean;
  onSubmit: (path: string, method: string, body: object) => void;
}) {
  const [people, setPeople] = useState<{ id: string; name: string }[]>();
  const [problem, setProblem] = useState("");
  useEffect(() => {
    if (task !== "forward") return;
    let active = true;
    void send<{ people: { id: string; name: string }[] }>(
      token,
      `/${gap.id}/people`,
    ).then(
      (result) => {
        if (active) setPeople(result.people);
      },
      (error: Error) => {
        if (active) setProblem(error.message);
      },
    );
    return () => {
      active = false;
    };
  }, [token, task, gap.id]);
  const confirm = (label: string) => (
    <ActionButton
      kind="primary"
      className="km-primary-action"
      type="submit"
      disabled={busy}
    >
      {busy ? "Salvando…" : label}
    </ActionButton>
  );
  return (
    <form
      className="km-question-form"
      onSubmit={(event) => {
        event.preventDefault();
        const fields = Object.fromEntries(new FormData(event.currentTarget));
        if (task === "answer")
          onSubmit("/answer", "POST", {
            ...fields,
            ...(gap.draft ? { revision: gap.draft.revision } : {}),
          });
        else if (task === "return")
          onSubmit("/decision", "POST", {
            ...fields,
            approved: false,
            revision: gap.draft?.revision,
          });
        else if (task === "dismiss") onSubmit("/dismissal", "POST", fields);
        else if (task === "merge") onSubmit("/merge", "POST", fields);
        else onSubmit("", "PATCH", fields);
      }}
    >
      {problem && <p role="alert">{problem}</p>}
      {task === "answer" && (
        <>
          {gap.note && (
            <p>
              <strong>Pedido de ajuste:</strong> {gap.note}
            </p>
          )}
          <label>
            Título do documento
            <input
              name="title"
              required
              maxLength={160}
              placeholder="Ex.: Valor do vale-refeição"
              defaultValue={gap.draft?.title}
            />
          </label>
          <label>
            Resposta
            <textarea
              name="content"
              required
              maxLength={20000}
              rows={8}
              defaultValue={gap.draft?.content}
            />
          </label>
          <p>
            A resposta vira um rascunho no espaço “{gap.space}”, visível a quem
            lê esse espaço. Não copie dados pessoais da pergunta. O Chat só usa
            a resposta depois que alguém aprovar.
          </p>
          {confirm("Salvar rascunho")}
        </>
      )}
      {task === "return" && (
        <>
          <label>
            O que precisa mudar
            <textarea name="note" required maxLength={500} rows={4} />
          </label>
          {confirm("Devolver")}
        </>
      )}
      {task === "dismiss" && (
        <>
          <label>
            Motivo, que aparece para quem perguntou
            <textarea name="note" required maxLength={500} rows={3} />
          </label>
          {confirm("Encerrar")}
        </>
      )}
      {task === "merge" && (
        <>
          <p>Use quando uma resposta só atende às duas perguntas.</p>
          <label>
            Pergunta igual a esta
            <select name="into" required>
              {others.map(({ id, question }) => (
                <option key={id} value={id}>
                  {question}
                </option>
              ))}
            </select>
          </label>
          {confirm("Juntar")}
        </>
      )}
      {task === "forward" &&
        (people ? (
          <>
            <label>
              Quem pode responder
              <select name="assigneeId" required>
                {people.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </label>
            {confirm("Encaminhar")}
          </>
        ) : (
          !problem && <p role="status">Carregando…</p>
        ))}
    </form>
  );
}

function WaitingQuestion({
  gap,
  others,
  busy,
  onTask,
  onApprove,
  onSplit,
  onOpenDocument,
}: {
  gap: Waiting;
  others: Waiting[];
  busy: boolean;
  onTask: (task: Task) => void;
  onApprove: () => void;
  onSplit: (question: string) => void;
  onOpenDocument: (page: string) => void;
}) {
  const open = gap.state === "open";
  return (
    <li className="km-source-card km-question" data-state={gap.state}>
      <div>
        <strong>{gap.question}</strong>
        <small>
          {waitingStates[gap.state]} · {gap.space} ·{" "}
          {gap.people === 1 ? "1 pessoa" : `${gap.people} pessoas`}
          {gap.assignedToMe
            ? " · com você"
            : gap.assignee
              ? ` · com ${gap.assignee}`
              : ""}
        </small>
      </div>
      {gap.questions.length > 1 && (
        <details>
          <summary>{gap.questions.length} perguntas parecidas</summary>
          <ul>
            {gap.questions.map(({ id, content }) => (
              <li key={id}>
                {content}{" "}
                {gap.mayAnswer && (
                  <button
                    type="button"
                    disabled={busy}
                    aria-label={"Separar: " + content}
                    onClick={() => onSplit(id)}
                  >
                    Separar
                  </button>
                )}
              </li>
            ))}
          </ul>
        </details>
      )}
      {gap.note && (
        <p>
          <strong>Pedido de ajuste:</strong> {gap.note}
        </p>
      )}
      {gap.draft && (
        <blockquote>
          <strong>{gap.draft.title}</strong>
          <p>{gap.draft.content}</p>
        </blockquote>
      )}
      {gap.needsAnother && (
        <p>
          Este espaço pede a aprovação de outra pessoa, que possa aprovar e
          publicar.
        </p>
      )}
      <div className="km-question-actions">
        {gap.mayDecide && (
          <>
            <ActionButton
              kind="primary"
              className="km-primary-action"
              disabled={busy}
              onClick={onApprove}
            >
              Aprovar e publicar
            </ActionButton>
            <ActionButton disabled={busy} onClick={() => onTask("return")}>
              {tasks.return}
            </ActionButton>
          </>
        )}
        {gap.mayAnswer && (
          <ActionButton
            {...(open
              ? { kind: "primary" as const, className: "km-primary-action" }
              : {})}
            disabled={busy}
            onClick={() => onTask("answer")}
          >
            {open ? "Responder" : "Editar resposta"}
          </ActionButton>
        )}
        {gap.draft && (
          <ActionButton
            kind="ghost"
            onClick={() => onOpenDocument(gap.draft!.pageId)}
          >
            Abrir na Wiki
          </ActionButton>
        )}
        {open &&
          gap.mayAnswer &&
          (["forward", "merge", "dismiss"] as const)
            .filter((task) => task !== "merge" || others.length)
            .map((task) => (
              <ActionButton
                key={task}
                kind="ghost"
                disabled={busy}
                onClick={() => onTask(task)}
              >
                {tasks[task]}
              </ActionButton>
            ))}
      </div>
    </li>
  );
}

// Questions waiting for this person, and the ones they sent.
export function Questions({
  token,
  onOpenDocument,
  onChat,
}: {
  token: string;
  onOpenDocument: (page: string) => void;
  onChat: () => void;
}) {
  const [overview, setOverview] = useState<Overview>();
  const [failed, setFailed] = useState(false);
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [doing, setDoing] = useState<{ task: Task; gap: Waiting }>();
  const live = useRef(true);
  const load = useCallback(async () => {
    try {
      const result = await send<Overview>(token, "");
      if (!live.current) return;
      setOverview(result);
      setFailed(false);
    } catch {
      if (live.current) setFailed(true);
    }
  }, [token]);
  useEffect(() => {
    live.current = true;
    void load();
    return () => {
      live.current = false;
    };
  }, [load]);

  async function act(
    path: string,
    method: string,
    body: object | undefined,
    done: string,
  ) {
    setBusy(true);
    setProblem("");
    setNotice("");
    try {
      await send(token, path, method, body);
      setDoing(undefined);
      setNotice(done);
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      await load();
      setBusy(false);
    }
  }
  const done: Record<Task, string> = {
    answer: "Rascunho salvo. Falta a aprovação para o Chat usar.",
    return: "Resposta devolvida com o seu pedido.",
    forward: "Pergunta encaminhada.",
    dismiss: "Pergunta encerrada. Quem perguntou verá o motivo.",
    merge: "Perguntas reunidas.",
  };
  const similar = (gap: Waiting) =>
    (overview?.queue ?? []).filter(
      ({ id, spaceId, state, mayAnswer }) =>
        id !== gap.id &&
        spaceId === gap.spaceId &&
        state === "open" &&
        mayAnswer,
    );

  return (
    <div className="km-questions">
      {notice && <p role="status">{notice}</p>}
      {problem && !doing && <p role="alert">{problem}</p>}
      {failed && (
        <p role="alert">
          Não foi possível carregar as perguntas.{" "}
          <button type="button" onClick={() => void load()}>
            Tentar novamente
          </button>
        </p>
      )}
      {!overview && !failed && (
        <p className="km-skeleton" role="status">
          Carregando perguntas…
        </p>
      )}
      {overview && (
        <>
          <section aria-labelledby="km-questions-waiting">
            <h3 id="km-questions-waiting">Esperando resposta</h3>
            {overview.queue.length ? (
              <ul className="km-source-list">
                {overview.queue.map((gap) => (
                  <WaitingQuestion
                    key={gap.id}
                    gap={gap}
                    others={similar(gap)}
                    busy={busy}
                    onTask={(task) => {
                      setProblem("");
                      setDoing({ task, gap });
                    }}
                    onApprove={() =>
                      void act(
                        `/${gap.id}/decision`,
                        "POST",
                        { approved: true, revision: gap.draft?.revision },
                        "Resposta publicada. Em instantes o Chat já responde com ela.",
                      )
                    }
                    onSplit={(questionId) =>
                      void act(
                        `/${gap.id}/split`,
                        "POST",
                        { questionId },
                        "Pergunta separada.",
                      )
                    }
                    onOpenDocument={onOpenDocument}
                  />
                ))}
              </ul>
            ) : (
              <p>
                Nenhuma pergunta espera por você. Elas aparecem aqui quando
                alguém envia uma pergunta que o Chat não soube responder, em um
                espaço que você pode editar ou publicar.
              </p>
            )}
          </section>
          <section aria-labelledby="km-questions-sent">
            <h3 id="km-questions-sent">Perguntas que você enviou</h3>
            {overview.sent.length ? (
              <ul className="km-source-list">
                {overview.sent.map((item) => (
                  <li
                    key={item.id}
                    className="km-source-card km-question"
                    data-state={item.state}
                  >
                    <div>
                      <strong>{item.question}</strong>
                      <small>
                        {moment(item.sentAt)} · {sentStates[item.state]}
                      </small>
                    </div>
                    {item.note && (
                      <p>
                        <strong>Motivo:</strong> {item.note}
                      </p>
                    )}
                    {item.hidden && (
                      <p>
                        O documento com a resposta é restrito. Peça acesso a
                        quem cuida do espaço.
                      </p>
                    )}
                    <div className="km-question-actions">
                      {item.pageId && (
                        <>
                          <ActionButton
                            onClick={() => onOpenDocument(item.pageId!)}
                          >
                            Abrir resposta
                          </ActionButton>
                          <ActionButton kind="ghost" onClick={onChat}>
                            Perguntar no Chat
                          </ActionButton>
                        </>
                      )}
                      <ActionButton
                        kind="ghost"
                        disabled={busy}
                        onClick={() =>
                          void act(
                            "/questions/" + item.id,
                            "DELETE",
                            undefined,
                            "Pergunta retirada.",
                          )
                        }
                      >
                        {item.state === "answered" || item.state === "dismissed"
                          ? "Tirar da lista"
                          : "Retirar pergunta"}
                      </ActionButton>
                    </div>
                  </li>
                ))}
              </ul>
            ) : (
              <p>
                Quando o Chat não encontrar uma resposta, use “Enviar a quem
                conhece o assunto”.
              </p>
            )}
          </section>
        </>
      )}
      {doing && (
        <ActionDrawer
          title={tasks[doing.task]}
          onClose={() => setDoing(undefined)}
        >
          {problem && <p role="alert">{problem}</p>}
          <p>{doing.gap.question}</p>
          <TaskForm
            token={token}
            task={doing.task}
            gap={doing.gap}
            others={similar(doing.gap)}
            busy={busy}
            onSubmit={(path, method, body) =>
              void act(
                "/" + doing.gap.id + path,
                method,
                body,
                done[doing.task],
              )
            }
          />
        </ActionDrawer>
      )}
    </div>
  );
}
