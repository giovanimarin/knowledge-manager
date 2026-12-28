import { useEffect, useState } from "react";
import { ActionButton } from "./module-experience";
import { refusal } from "./problem";
import { request } from "./step-up";

type State = {
  revision: number;
  published: number | null;
  publishedAt: string | null;
  mayPublish: boolean;
  waitingApproval: boolean;
};

async function call<T>(token: string, path: string, body?: object) {
  const response = await request(
    "/v1/editor" + path,
    {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
    10000,
  );
  if (!response.ok) throw await refusal(response);
  return (await response.json()) as T;
}

// Says whether the chat already uses the document and publishes it.
export function Publication({
  token,
  page,
  revision,
  replaced,
  onState,
  onPublished,
  onChanged,
}: {
  token: string;
  page: string;
  revision: number;
  replaced: boolean;
  onState: (published: boolean) => void;
  onPublished: () => void;
  onChanged: () => void;
}) {
  const [state, setState] = useState<State>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const path = "/pages/" + page + "/publication";
  useEffect(() => {
    let active = true;
    void call<State>(token, path + "/state").then(
      (result) => {
        if (!active) return;
        setState(result);
        onState(result.published !== null);
      },
      (error: Error) => {
        if (active) setProblem(error.message);
      },
    );
    return () => {
      active = false;
    };
  }, [token, path, revision]);

  async function publish() {
    setBusy(true);
    setProblem("");
    try {
      // Only publishes the text that is on the screen.
      const latest = await call<State>(token, path + "/state");
      if (latest.revision !== revision) {
        onChanged();
        throw new Error(
          "O documento mudou desde que você abriu. Confira o texto atual e publique de novo.",
        );
      }
      await call(token, path, { expectedRevision: revision });
      setState(await call<State>(token, path + "/state"));
      onState(true);
      onPublished();
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!state) return problem ? <p role="alert">{problem}</p> : null;
  const current = state.published === state.revision;
  const draft = state.published === null;
  return (
    <div
      className="km-publication"
      data-state={current ? "published" : "draft"}
      role="group"
      aria-label="Publicação"
    >
      <div>
        <strong>
          {current
            ? "Publicado"
            : draft
              ? "Rascunho"
              : "Mudanças não publicadas"}
        </strong>
        <p>
          {current
            ? replaced
              ? "O Chat não responde com este documento, porque ele foi substituído."
              : "O Chat já pode responder com este documento."
            : draft
              ? "O Chat ainda não usa este documento."
              : "O Chat ainda responde com a versão publicada antes."}
          {!current &&
            (!state.mayPublish
              ? " Peça a publicação a quem pode publicar neste espaço."
              : state.waitingApproval &&
                " Este espaço pede aprovação antes. Solicite em “Versões, revisão e publicação”, no editor colaborativo.")}
        </p>
        {problem && <p role="alert">{problem}</p>}
      </div>
      {!current && state.mayPublish && !state.waitingApproval && (
        <ActionButton
          kind="primary"
          disabled={busy}
          onClick={() => void publish()}
        >
          {draft ? "Publicar" : "Publicar mudanças"}
        </ActionButton>
      )}
    </div>
  );
}
