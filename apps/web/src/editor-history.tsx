import { useEffect, useState, type FormEvent } from "react";
import { stateLabel } from "./labels";

type Revision = {
  revision: number;
  title: string;
  actor_name?: string | null;
  saved_at?: string;
};
type Diff = {
  before: number;
  after: number;
  changes: {
    id: string;
    before: { text: string } | null;
    after: { text: string } | null;
  }[];
};
type Review = {
  id: string;
  revision: number;
  reviewer_name: string | null;
  mine: boolean;
  status: string;
};
type Person = { id: string; name: string };
type Policy = { approval_required: boolean; retention_days: number };
type Call = <T>(suffix: string, method?: string, body?: unknown) => Promise<T>;

// Shows the policy in force before letting anybody change it.
function SpacePolicy({ spaceId, call }: { spaceId: string; call: Call }) {
  const [opened, setOpened] = useState(false);
  const [attempts, setAttempts] = useState(0);
  const [policy, setPolicy] = useState<Policy>();
  const [problem, setProblem] = useState("");
  const [notice, setNotice] = useState("");
  const path = "/spaces/" + spaceId + "/policy";
  useEffect(() => {
    if (!opened) return;
    let active = true;
    setPolicy(undefined);
    setProblem("");
    setNotice("");
    void call<Policy>(path).then(
      (value) => {
        if (active) setPolicy(value);
      },
      () => {
        if (active)
          setProblem(
            "Não foi possível ler a política atual deste espaço. Só quem define os acessos do espaço pode vê-la e mudá-la.",
          );
      },
    );
    return () => {
      active = false;
    };
  }, [opened, path, attempts]);
  return (
    <details onToggle={(event) => setOpened(event.currentTarget.open)}>
      <summary>Política do espaço</summary>
      {problem && (
        <>
          <p role="alert">{problem}</p>
          <button
            type="button"
            onClick={() => setAttempts((count) => count + 1)}
          >
            Tentar de novo
          </button>
        </>
      )}
      {notice && <p role="status">{notice}</p>}
      {opened && !policy && !problem && (
        <p role="status">Lendo a política atual…</p>
      )}
      {policy && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            setNotice("");
            void call<Policy>(path, "PATCH", {
              approvalRequired: policy.approval_required,
              retentionDays: policy.retention_days,
            }).then(
              (value) => {
                setPolicy(value);
                setNotice("Política salva.");
              },
              (error: Error) => setNotice(error.message),
            );
          }}
        >
          <label>
            Exigir aprovação{" "}
            <input
              type="checkbox"
              checked={policy.approval_required}
              onChange={(event) =>
                setPolicy({
                  ...policy,
                  approval_required: event.target.checked,
                })
              }
            />
          </label>
          <label>
            Retenção de versões em dias{" "}
            <input
              type="number"
              min="1"
              max="3650"
              value={policy.retention_days || ""}
              onChange={(event) =>
                setPolicy({
                  ...policy,
                  retention_days: Number(event.target.value),
                })
              }
              required
            />
          </label>
          <button>Salvar política</button>
        </form>
      )}
    </details>
  );
}

export function EditorHistory({
  pageId,
  spaceId,
  token,
  sequence,
}: {
  pageId: string;
  spaceId: string | null;
  token: string;
  sequence: number;
}) {
  const [versions, setVersions] = useState<Revision[]>([]);
  const [reviews, setReviews] = useState<Review[]>([]);
  const [people, setPeople] = useState<Person[]>();
  const [diff, setDiff] = useState<Diff>();
  const [message, setMessage] = useState("");
  const [notification, setNotification] = useState<string>();
  const [published, setPublished] = useState<Revision>();
  const path = "/pages/" + pageId;
  async function call<T>(
    suffix: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    const response = await fetch("/v1/editor" + suffix, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok)
      throw new Error(
        response.status === 409
          ? "A revisão mudou. Aguarde a sincronização."
          : "Operação indisponível para este acesso.",
      );
    return (await response.json()) as T;
  }
  function attempt(action: () => Promise<void>) {
    setMessage("");
    setNotification(undefined);
    void action().catch((error: Error) => setMessage(error.message));
  }
  function submit(
    event: FormEvent<HTMLFormElement>,
    action: (form: FormData) => Promise<void>,
  ) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    attempt(() => action(form));
  }
  async function loadReviews() {
    setReviews(await call(path + "/reviews"));
  }

  return (
    <details>
      <summary>Versões, revisão e publicação</summary>
      {message && <p role="alert">{message}</p>}
      {notification && <p role="status">{notification}</p>}
      <button
        type="button"
        onClick={() =>
          attempt(async () => {
            setVersions(await call(path + "/versions"));
          })
        }
      >
        Carregar versões
      </button>
      <ol>
        {versions.map((version) => (
          <li key={version.revision}>
            Revisão {version.revision} · {version.title}{" "}
            {version.saved_at &&
              new Date(version.saved_at).toLocaleString("pt-BR")}
            {version.actor_name && <small> · Autor {version.actor_name}</small>}
            <button
              type="button"
              onClick={() =>
                attempt(async () => {
                  setDiff(
                    await call(
                      path + "/versions/" + version.revision + "/diff",
                    ),
                  );
                })
              }
            >
              Comparar revisão {version.revision}
            </button>
            <button
              type="button"
              onClick={() =>
                attempt(async () => {
                  await call(
                    path + "/versions/" + version.revision + "/restore",
                    "POST",
                    { expectedRevision: sequence },
                  );
                  setVersions(await call(path + "/versions"));
                  setNotification("Nova revisão criada.");
                })
              }
            >
              Restaurar revisão {version.revision}
            </button>
          </li>
        ))}
      </ol>
      {diff && (
        <section aria-label="Comparação de versões">
          <h5>
            Revisões {diff.before} e {diff.after}
          </h5>
          {!diff.changes.length && (
            <p>Sem diferenças no conteúdo dos blocos.</p>
          )}
          <ul>
            {diff.changes.map((change) => (
              <li key={change.id}>
                {change.before && <del>{change.before.text}</del>}{" "}
                {change.after && <ins>{change.after.text}</ins>}
              </li>
            ))}
          </ul>
        </section>
      )}
      <form
        onSubmit={(event) =>
          submit(event, async (form) => {
            await call(path + "/reviews", "POST", {
              reviewerId: form.get("reviewer"),
              expectedRevision: sequence,
            });
            await loadReviews();
          })
        }
      >
        {people ? (
          people.length ? (
            <label>
              Quem vai revisar{" "}
              <select name="reviewer" required defaultValue="">
                <option value="">Selecionar</option>
                {people.map((person) => (
                  <option key={person.id} value={person.id}>
                    {person.name}
                  </option>
                ))}
              </select>
            </label>
          ) : (
            <p>
              Ninguém mais pode aprovar este documento. Peça a quem administra a
              empresa para dar essa permissão a alguém.
            </p>
          )
        ) : (
          <button
            type="button"
            onClick={() =>
              attempt(async () => {
                setPeople(await call(path + "/reviewers"));
              })
            }
          >
            Escolher quem vai revisar
          </button>
        )}
        {!!people?.length && <button>Solicitar revisão</button>}
      </form>
      <button type="button" onClick={() => attempt(loadReviews)}>
        Carregar revisões para aprovação
      </button>
      <ul>
        {reviews.map((review) => (
          <li key={review.id}>
            Revisão {review.revision} · {stateLabel(review.status)}
            {review.reviewer_name && " · " + review.reviewer_name}
            {review.mine &&
              [true, false].map((approved) => (
                <button
                  type="button"
                  key={String(approved)}
                  onClick={() =>
                    attempt(async () => {
                      await call(
                        path + "/reviews/" + review.id + "/decision",
                        "POST",
                        { approved },
                      );
                      await loadReviews();
                    })
                  }
                >
                  {approved ? "Aprovar" : "Rejeitar"}
                </button>
              ))}
          </li>
        ))}
      </ul>
      <form
        onSubmit={(event) =>
          submit(event, async (form) => {
            const version = String(form.get("revision") ?? "");
            const expires = String(form.get("expires") ?? "");
            const review = String(form.get("reviewAt") ?? "");
            await call(path + "/publication", "POST", {
              expectedRevision: sequence,
              ...(version ? { revision: Number(version) } : {}),
              ...(expires
                ? { expiresAt: new Date(expires).toISOString() }
                : {}),
              ...(review ? { reviewAt: new Date(review).toISOString() } : {}),
            });
            setPublished(await call(path + "/publication"));
            setNotification("Publicação disponível.");
          })
        }
      >
        <label>
          Revisão para publicar{" "}
          <input
            type="number"
            name="revision"
            min="1"
            placeholder={String(sequence)}
          />
        </label>
        <label>
          Validade <input name="expires" type="datetime-local" />
        </label>
        <label>
          Revisar em <input name="reviewAt" type="datetime-local" />
        </label>
        <button>Publicar revisão</button>
      </form>
      <button
        type="button"
        onClick={() =>
          attempt(async () => {
            setPublished(await call(path + "/publication"));
          })
        }
      >
        Ver revisão publicada
      </button>
      {published && (
        <p>
          Publicada: revisão {published.revision} · {published.title}
        </p>
      )}
      <button
        type="button"
        onClick={() =>
          attempt(async () => {
            await call(path + "/publication", "DELETE", {
              expectedRevision: sequence,
            });
            setPublished(undefined);
            setNotification("Publicação arquivada.");
          })
        }
      >
        Arquivar publicação
      </button>
      {spaceId && <SpacePolicy key={spaceId} spaceId={spaceId} call={call} />}
    </details>
  );
}
