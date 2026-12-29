import { useEffect, useState } from "react";
import { History } from "lucide-react";
import { ActionDrawer } from "./action-drawer";
import { ActionButton } from "./module-experience";
import { refusal } from "./problem";
import { request } from "./step-up";

type Titled = { id: string; title: string };
export type DocumentStatus =
  | { state: "current" }
  | { state: "replaced"; since: string; by?: Titled }
  | {
      state: "conflict";
      with: (Titled & { mark: string; since: string; maySettle?: boolean })[];
    };
type Detail = Titled & {
  status: DocumentStatus;
  mayMark: boolean;
  versions: {
    id: string;
    revision: number;
    publishedAt: string;
    until: string | null;
  }[];
};
type Side = { id: string; revision: number; publishedAt: string };
type Comparison = {
  before: Side;
  after: Side;
  current: boolean;
  readable: boolean;
  changes: { section: string[]; before: string | null; after: string | null }[];
  more: number;
};

export async function documentCall<T>(
  token: string,
  path: string,
  method = "GET",
  body?: object,
) {
  const response = await request(
    "/v1/knowledge/documents" + path,
    {
      method,
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    },
    15000,
  );
  if (!response.ok) throw await refusal(response);
  return (await response.json()) as T;
}

export const day = (value: string) =>
  new Date(value).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });
export const moment = (value: string) =>
  new Date(value).toLocaleString("pt-BR", {
    dateStyle: "short",
    timeStyle: "short",
  });

// Shows what differs between two published versions, side by side.
export function VersionComparison({
  token,
  page,
  from,
  to,
  used = false,
}: {
  token: string;
  page: string;
  from: string;
  to?: string | undefined;
  used?: boolean;
}) {
  const [result, setResult] = useState<Comparison>();
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let active = true;
    setResult(undefined);
    setProblem("");
    void documentCall<Comparison>(
      token,
      `/${page}/changes?${new URLSearchParams({ from, ...(to ? { to } : {}) })}`,
    ).then(
      (value) => {
        if (active) setResult(value);
      },
      (error: Error) => {
        if (active) setProblem(error.message);
      },
    );
    return () => {
      active = false;
    };
  }, [token, page, from, to]);
  if (problem) return <p role="alert">{problem}</p>;
  if (!result)
    return (
      <p className="km-skeleton" role="status">
        Comparando as versões…
      </p>
    );
  const { before, after, changes } = result;
  return (
    <section className="km-comparison" aria-label="Comparação das versões">
      <div className="km-comparison-row">
        <h5>
          Versão {before.revision}
          {used ? ", usada na resposta" : ""}
          <small>Publicada em {moment(before.publishedAt)}</small>
        </h5>
        <h5>
          Versão {after.revision}
          {result.current ? ", atual" : ""}
          <small>Publicada em {moment(after.publishedAt)}</small>
        </h5>
      </div>
      {!result.readable ? (
        <p>
          O texto de uma das versões não está disponível para comparar. Se ela
          acabou de ser publicada, tente de novo em um minuto. Arquivos muito
          grandes não são comparados.
        </p>
      ) : (
        !changes.length && <p>O texto é o mesmo nas duas versões.</p>
      )}
      <ol>
        {changes.map((change, index) => (
          <li key={index}>
            {!!change.section.length && (
              <small>{change.section.join(" › ")}</small>
            )}
            <div className="km-comparison-row">
              {change.before === null ? (
                <p className="km-comparison-none">Não existia</p>
              ) : (
                <del data-label="Antes">{change.before}</del>
              )}
              {change.after === null ? (
                <p className="km-comparison-none">Foi retirado</p>
              ) : (
                <ins data-label="Depois">{change.after}</ins>
              )}
            </div>
          </li>
        ))}
      </ol>
      {result.more > 0 && (
        <p>
          Há mais {result.more} mudanças. Abra o documento para ver o texto
          inteiro.
        </p>
      )}
    </section>
  );
}

export function StatusNote({ status }: { status: DocumentStatus }) {
  if (status.state === "replaced")
    return (
      <>
        Substituído
        {status.by ? ` por “${status.by.title}”` : ""} em {day(status.since)}
      </>
    );
  if (status.state === "conflict")
    return (
      <>
        Em conflito com{" "}
        {status.with.map(({ title }) => `“${title}”`).join(" e ")}
      </>
    );
  return <>Vigente</>;
}

function MarkForm({
  token,
  detail,
  onMark,
  busy,
}: {
  token: string;
  detail: Detail;
  onMark: (state: string, other: string) => void;
  busy: boolean;
}) {
  const [text, setText] = useState("");
  const [options, setOptions] = useState<Titled[]>([]);
  const [state, setState] = useState("replaced");
  const [other, setOther] = useState("");
  useEffect(() => {
    let active = true;
    const timer = setTimeout(() => {
      void documentCall<{ documents: Titled[] }>(
        token,
        "?" + new URLSearchParams({ q: text }),
      ).then(
        ({ documents }) => {
          if (!active) return;
          const found = documents.filter(({ id }) => id !== detail.id);
          setOptions(found);
          setOther((chosen) =>
            found.some(({ id }) => id === chosen) ? chosen : "",
          );
        },
        () => {
          if (active) setOptions([]);
        },
      );
    }, 250);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [token, text, detail.id]);
  return (
    <form
      className="km-mark-form"
      onSubmit={(event) => {
        event.preventDefault();
        if (other) onMark(state, other);
      }}
    >
      <h5>Mudar a situação</h5>
      <label>
        Situação
        <select
          value={state}
          onChange={(event) => setState(event.target.value)}
        >
          <option value="replaced">Foi substituído por outro documento</option>
          <option value="conflict">Está em conflito com outro documento</option>
        </select>
      </label>
      <label>
        Procurar o outro documento
        <input
          type="search"
          value={text}
          onChange={(event) => setText(event.target.value)}
        />
      </label>
      <label>
        Outro documento
        <select
          required
          value={other}
          onChange={(event) => setOther(event.target.value)}
        >
          <option value="">
            {options.length ? "Selecionar" : "Nenhum documento encontrado"}
          </option>
          {options.map(({ id, title }) => (
            <option key={id} value={id}>
              {title}
            </option>
          ))}
        </select>
      </label>
      <p>
        {state === "replaced"
          ? "O Chat deixa de responder com este documento. Ele continua guardado e pode voltar a valer."
          : "O Chat continua usando os dois e avisa que eles discordam."}
      </p>
      <ActionButton type="submit" disabled={busy || !other}>
        Salvar situação
      </ActionButton>
    </form>
  );
}

function HistoryPanel({
  token,
  page,
  onChanged,
}: {
  token: string;
  page: string;
  onChanged?: ((status: DocumentStatus) => void) | undefined;
}) {
  const [detail, setDetail] = useState<Detail>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState("");
  useEffect(() => {
    let active = true;
    void documentCall<Detail>(token, "/" + page).then(
      (value) => {
        if (active) setDetail(value);
      },
      (error: Error) => {
        if (active) setProblem(error.message);
      },
    );
    return () => {
      active = false;
    };
  }, [token, page]);

  async function change(path: string, method: string, body?: object) {
    setBusy(true);
    setProblem("");
    try {
      const value = await documentCall<Detail>(
        token,
        "/" + page + path,
        method,
        body,
      );
      setDetail(value);
      onChanged?.(value.status);
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (!detail)
    return problem ? (
      <p role="alert">{problem}</p>
    ) : (
      <p className="km-skeleton" role="status">
        Carregando o histórico…
      </p>
    );
  const { status, versions } = detail;
  return (
    <div className="km-history">
      {problem && <p role="alert">{problem}</p>}
      <p className="km-document-status" data-state={status.state}>
        <StatusNote status={status} />
      </p>
      {status.state === "replaced" && detail.mayMark && (
        <ActionButton
          disabled={busy}
          onClick={() => void change("/replacement", "DELETE")}
        >
          Voltar a usar este documento
        </ActionButton>
      )}
      {status.state === "conflict" &&
        status.with
          .filter(({ maySettle }) => maySettle)
          .map(({ mark, title }) => (
            <ActionButton
              key={mark}
              disabled={busy}
              onClick={() => void change("/marks/" + mark, "DELETE")}
            >
              Conflito com “{title}” resolvido
            </ActionButton>
          ))}
      <h5>Versões publicadas</h5>
      <ol className="km-history-versions">
        {versions.map((version, index) => {
          const previous = versions[index + 1];
          return (
            <li key={version.id}>
              <span>
                <strong>Versão {version.revision}</strong>{" "}
                {version.until
                  ? `de ${moment(version.publishedAt)} a ${moment(version.until)}`
                  : `atual, desde ${moment(version.publishedAt)}`}
              </span>
              {previous ? (
                <ActionButton
                  aria-expanded={open === version.id}
                  onClick={() => setOpen(open === version.id ? "" : version.id)}
                >
                  {open === version.id ? "Fechar" : "Ver o que mudou"}
                </ActionButton>
              ) : (
                <small>Primeira versão guardada</small>
              )}
              {previous && open === version.id && (
                <VersionComparison
                  token={token}
                  page={page}
                  from={previous.id}
                  to={version.id}
                />
              )}
            </li>
          );
        })}
      </ol>
      {detail.mayMark && status.state !== "replaced" && (
        <MarkForm
          key={status.state}
          token={token}
          detail={detail}
          busy={busy}
          onMark={(state, otherId) =>
            void change("/marks", "POST", { state, otherId })
          }
        />
      )}
    </div>
  );
}

export function DocumentHistory({
  token,
  page,
  title,
  onChanged,
}: {
  token: string;
  page: string;
  title: string;
  onChanged?: (status: DocumentStatus) => void;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ActionButton
        aria-label={"Histórico e situação de " + title}
        onClick={() => setOpen(true)}
      >
        <History size={14} aria-hidden="true" /> Histórico
      </ActionButton>
      {open && (
        <ActionDrawer
          title={"Histórico de " + title}
          onClose={() => setOpen(false)}
        >
          <HistoryPanel token={token} page={page} onChanged={onChanged} />
        </ActionDrawer>
      )}
    </>
  );
}

// The situation of a published document, next to its publication state.
export function DocumentSituation({
  token,
  page,
  title,
  refresh,
  onStatus,
}: {
  token: string;
  page: string;
  title: string;
  refresh: number;
  onStatus: (replaced: boolean) => void;
}) {
  const show = (value?: DocumentStatus) => {
    setStatus(value);
    onStatus(value?.state === "replaced");
  };
  const [status, setStatus] = useState<DocumentStatus>();
  useEffect(() => {
    let active = true;
    void documentCall<Detail>(token, "/" + page).then(
      (value) => {
        if (active) show(value.status);
      },
      // The publication may have been withdrawn meanwhile.
      () => {
        if (active) show(undefined);
      },
    );
    return () => {
      active = false;
    };
  }, [token, page, refresh]);
  if (!status) return null;
  return (
    <div className="km-situation">
      <span className="km-document-status" data-state={status.state}>
        <StatusNote status={status} />
      </span>
      <DocumentHistory
        token={token}
        page={page}
        title={title}
        onChanged={show}
      />
    </div>
  );
}
