import { useEffect, useRef, useState } from "react";
import {
  Download,
  ExternalLink,
  FileText,
  GitCompare,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { ActionDrawer } from "./action-drawer";
import {
  documentCall,
  moment,
  StatusNote,
  VersionComparison,
  type DocumentStatus,
} from "./document-history";
import { providerNames } from "./sources";

export type Citation = {
  number?: number;
  href: string;
  pageId?: string;
  publicationId?: string;
  attachmentId?: string | null;
  revision?: number;
  publishedAt?: string;
  excerpt: string;
  quotes?: string[];
  section: string[];
  changed?: boolean;
  status?: DocumentStatus;
  mayMark?: boolean;
  // The version replaced by this one, in an answer about what changed.
  previous?: { id: string; revision: number; publishedAt: string };
  origin?: { provider: string; title: string; url: string | null };
};
export type Line = {
  text: string;
  citation: number;
  conflict?: boolean;
  at?: string;
};
export type Answer = {
  state: string;
  answer: Line[];
  citations: Citation[];
  changed?: boolean;
};

const headings: Record<string, string> = {
  general: "Complemento geral",
  partial: "Trechos encontrados",
  contradiction: "As fontes discordam",
  history: "O que mudou",
};

const version = ({ revision, publishedAt }: Citation) => {
  const published = new Date(publishedAt ?? "");
  return revision === undefined || Number.isNaN(published.getTime())
    ? "Versão não informada"
    : `Versão ${revision}, publicada em ${published.toLocaleDateString("pt-BR", { day: "2-digit", month: "2-digit", year: "numeric" })}`;
};

function OpenedSource({
  source,
  onClose,
}: {
  source: Citation;
  onClose: () => void;
}) {
  const panel = useRef<HTMLElement>(null);
  useEffect(() => panel.current?.focus(), [source]);
  return (
    <aside
      ref={panel}
      tabIndex={-1}
      aria-label="Fonte verificada"
      className="chat-citation"
    >
      <button type="button" onClick={onClose}>
        Fechar fonte
      </button>
      <p>
        {source.section.join(" › ")}
        {source.changed ? " (versão usada na resposta)" : ""}
      </p>
      <blockquote>{source.excerpt}</blockquote>
    </aside>
  );
}

const title = (source: Citation) => source.section[0] ?? "Documento";

// The two sides of a disagreement, with dates and a way to settle it.
function Conflict({
  token,
  answer,
  onSettled,
}: {
  token: string;
  answer: Answer;
  onSettled: () => void;
}) {
  const [chosen, setChosen] = useState<Citation>();
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const cited = [
    ...new Set(
      answer.answer.flatMap(({ conflict, citation }) =>
        conflict ? [citation] : [],
      ),
    ),
  ].flatMap((number) => answer.citations[number - 1] ?? []);
  const sources = cited.filter(
    ({ pageId }, index) =>
      cited.findIndex((other) => other.pageId === pageId) === index,
  );
  const newest = sources.reduce<Citation | undefined>(
    (latest, source) =>
      !latest || (source.publishedAt ?? "") > (latest.publishedAt ?? "")
        ? source
        : latest,
    undefined,
  );
  const others = (source: Citation) =>
    sources.filter(({ pageId }) => pageId !== source.pageId);
  const settled = sources.some(({ status }) => status?.state === "replaced");

  async function settle(kept: Citation) {
    setBusy(true);
    setProblem("");
    try {
      for (const { pageId } of others(kept))
        await documentCall(token, `/${pageId}/marks`, "POST", {
          state: "replaced",
          otherId: kept.pageId,
        });
      setChosen(undefined);
      onSettled();
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="chat-conflict" role="group" aria-label="Fontes em conflito">
      <p>
        {settled
          ? "Este conflito já foi resolvido. Pergunte de novo para ver a resposta atual."
          : "Os documentos abaixo dizem coisas diferentes. Confira qual está valendo antes de usar a informação."}
      </p>
      <ul>
        {sources.map((source) => (
          <li key={source.pageId}>
            <strong>{title(source)}</strong>
            {answer.answer
              .filter(
                ({ conflict, citation }) =>
                  conflict &&
                  answer.citations[citation - 1]?.pageId === source.pageId,
              )
              .map(({ text, citation }, index) => (
                <p key={index}>
                  {text} [{citation}]
                </p>
              ))}
            <small>
              {version(source)}
              {source === newest ? ". É a publicação mais recente." : ""}
            </small>
            {!settled && others(source).every(({ mayMark }) => mayMark) && (
              <button
                type="button"
                disabled={busy}
                onClick={() => setChosen(source)}
              >
                Este é o vigente
              </button>
            )}
          </li>
        ))}
      </ul>
      {chosen && (
        <div role="alertdialog" aria-label="Confirmar o documento vigente">
          <p>
            O Chat vai deixar de responder com{" "}
            {others(chosen)
              .map((other) => `“${title(other)}”`)
              .join(" e ")}
            , que fica marcado como substituído por “{title(chosen)}”. Dá para
            desfazer no histórico do documento.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => void settle(chosen)}
          >
            Confirmar
          </button>{" "}
          <button
            type="button"
            disabled={busy}
            onClick={() => setChosen(undefined)}
          >
            Cancelar
          </button>
        </div>
      )}
      {problem && <p role="alert">{problem}</p>}
    </div>
  );
}

export function ChatAnswer({
  token,
  onSettled,
  answer,
  opened,
  onCite,
  onClose,
  onOpenDocument,
  onOpenOriginal,
}: {
  token: string;
  onSettled: () => void;
  answer: Answer;
  opened?: Citation | undefined;
  onCite: (source: Citation) => void;
  onClose: () => void;
  onOpenDocument: (page: string) => void;
  onOpenOriginal: (page: string, version: string) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [compared, setCompared] = useState<Citation>();
  // Only a general complement, which is labeled as such, may lack a source.
  const lines = answer.answer.filter(
    ({ citation }) =>
      answer.state === "general" || answer.citations[citation - 1],
  );
  return (
    <div
      className={answer.citations.length ? "chat-answer" : "chat-answer-plain"}
    >
      <div>
        <h4>{headings[answer.state] ?? "Resposta"}</h4>
        {answer.state === "abstained" && (
          <p>
            Não encontrei essa informação nos documentos que você pode ver.
            Tente outras palavras ou avalie a resposta para registrar a lacuna.
          </p>
        )}
        {answer.changed && (
          <p role="status" className="chat-source-changed">
            Um documento lido para esta resposta mudou. Pergunte de novo para
            usar a versão atual.
          </p>
        )}
        {answer.state === "contradiction" && (
          <Conflict token={token} answer={answer} onSettled={onSettled} />
        )}
        {lines.map((line, index) => {
          // Shown above, next to the document that says it.
          if (line.conflict && answer.state === "contradiction") return null;
          const source = answer.citations[line.citation - 1];
          return (
            <p key={index}>
              {line.at && (
                <>
                  <strong>Em {moment(line.at)}:</strong>{" "}
                </>
              )}
              {line.text}{" "}
              {source && (
                <button
                  type="button"
                  onClick={(event) => {
                    trigger.current = event.currentTarget;
                    onCite(source);
                  }}
                  aria-label={"Abrir citação " + line.citation}
                >
                  [{line.citation}]
                </button>
              )}
            </p>
          );
        })}
      </div>
      {!!answer.citations.length && (
        <section aria-label="Fontes da resposta" className="chat-sources">
          <h4>Fontes</h4>
          <ol>
            {answer.citations.map((source, index) => (
              <li key={index}>
                <p className="chat-source-title">
                  <FileText size={15} aria-hidden="true" />
                  <span>
                    [{index + 1}] {source.section[0] ?? "Documento"}
                  </span>
                </p>
                {source.section.length > 1 && (
                  <small>{source.section.slice(1).join(" › ")}</small>
                )}
                {source.origin && (
                  <small>
                    {source.origin.provider === "upload"
                      ? providerNames.upload
                      : `${providerNames[source.origin.provider] ?? source.origin.provider}: ${source.origin.title}`}
                  </small>
                )}
                <small>
                  {version(source)}
                  {source.previous
                    ? `. Antes: versão ${source.previous.revision}.`
                    : ""}
                </small>
                {source.changed && (
                  <p className="chat-source-changed">Esta fonte mudou</p>
                )}
                {source.status && source.status.state !== "current" && (
                  <p className="chat-source-changed">
                    <StatusNote status={source.status} />
                  </p>
                )}
                {(source.changed || source.previous) &&
                  source.pageId &&
                  source.publicationId && (
                    <button type="button" onClick={() => setCompared(source)}>
                      <GitCompare size={14} aria-hidden="true" /> Ver as duas
                      versões
                    </button>
                  )}
                {(source.quotes ?? []).map((quote, position) => (
                  <blockquote key={position}>{quote}</blockquote>
                ))}
                {source.origin ? (
                  source.origin.url ? (
                    <a
                      href={source.origin.url}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <ExternalLink size={14} aria-hidden="true" /> Abrir
                      original
                    </a>
                  ) : (
                    source.pageId &&
                    source.attachmentId && (
                      <button
                        type="button"
                        onClick={() =>
                          onOpenOriginal(source.pageId!, source.attachmentId!)
                        }
                      >
                        <Download size={14} aria-hidden="true" /> Baixar
                        original
                      </button>
                    )
                  )
                ) : (
                  source.pageId && (
                    <button
                      type="button"
                      onClick={() => onOpenDocument(source.pageId!)}
                    >
                      <ExternalLink size={14} aria-hidden="true" />{" "}
                      {source.changed
                        ? "Abrir versão atual"
                        : "Abrir documento"}
                    </button>
                  )
                )}
              </li>
            ))}
          </ol>
          {opened && (
            <OpenedSource
              source={opened}
              onClose={() => {
                onClose();
                trigger.current?.focus();
              }}
            />
          )}
        </section>
      )}
      {compared && (
        <ActionDrawer
          title={"O que mudou em " + title(compared)}
          onClose={() => setCompared(undefined)}
        >
          <VersionComparison
            token={token}
            page={compared.pageId!}
            from={compared.previous?.id ?? compared.publicationId!}
            to={compared.previous && compared.publicationId}
            used={!compared.previous}
          />
        </ActionDrawer>
      )}
    </div>
  );
}

export function AnswerFeedback({
  value,
  disabled,
  onRate,
}: {
  value: string | null;
  disabled: boolean;
  onRate: (value: "helpful" | "unhelpful") => void;
}) {
  return (
    <div role="group" aria-label="Avaliar resposta" className="chat-feedback">
      {(["helpful", "unhelpful"] as const).map((option) => (
        <button
          key={option}
          type="button"
          disabled={disabled}
          aria-pressed={value === option}
          onClick={() => onRate(option)}
        >
          {option === "helpful" ? (
            <ThumbsUp size={14} aria-hidden="true" />
          ) : (
            <ThumbsDown size={14} aria-hidden="true" />
          )}{" "}
          {option === "helpful" ? "Útil" : "Pouco útil"}
        </button>
      ))}
    </div>
  );
}
