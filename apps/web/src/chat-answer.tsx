import { useEffect, useRef } from "react";
import {
  Download,
  ExternalLink,
  FileText,
  ThumbsDown,
  ThumbsUp,
} from "lucide-react";
import { providerNames } from "./sources";

export type Citation = {
  number?: number;
  href: string;
  pageId?: string;
  attachmentId?: string | null;
  revision?: number;
  publishedAt?: string;
  excerpt: string;
  quotes?: string[];
  section: string[];
  changed?: boolean;
  origin?: { provider: string; title: string; url: string | null };
};
export type Line = { text: string; citation: number };
export type Answer = {
  state: string;
  answer: Line[];
  citations: Citation[];
  changed?: boolean;
};

const headings: Record<string, string> = {
  general: "Complemento geral",
  partial: "Trechos encontrados",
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

export function ChatAnswer({
  answer,
  opened,
  onCite,
  onClose,
  onOpenDocument,
  onOpenOriginal,
}: {
  answer: Answer;
  opened?: Citation | undefined;
  onCite: (source: Citation) => void;
  onClose: () => void;
  onOpenDocument: (page: string) => void;
  onOpenOriginal: (page: string, version: string) => void;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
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
        {lines.map((line, index) => {
          const source = answer.citations[line.citation - 1];
          return (
            <p key={index}>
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
                <small>{version(source)}</small>
                {source.changed && (
                  <p className="chat-source-changed">Esta fonte mudou</p>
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
