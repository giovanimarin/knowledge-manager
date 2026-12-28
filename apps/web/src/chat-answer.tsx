import { ExternalLink, FileText, ThumbsDown, ThumbsUp } from "lucide-react";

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
};
export type Line = { text: string; citation: number };
export type Answer = { state: string; answer: Line[]; citations: Citation[] };

const headings: Record<string, string> = {
  general: "Complemento geral",
  partial: "Trechos encontrados",
};

const date = (value: string) =>
  new Date(value).toLocaleDateString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    year: "numeric",
  });

export function ChatAnswer({
  answer,
  opened,
  onCite,
  onClose,
  onOpenDocument,
}: {
  answer: Answer;
  opened?: Citation | undefined;
  onCite: (source: Citation) => void;
  onClose: () => void;
  onOpenDocument: (page: string) => void;
}) {
  const changed = answer.citations.some((source) => source.changed);
  return (
    <div
      className={answer.citations.length ? "chat-answer" : "chat-answer-plain"}
    >
      <div>
        <strong>{headings[answer.state] ?? "Resposta"}</strong>
        {answer.state === "abstained" && (
          <p>
            Não encontrei essa informação nos documentos que você pode ver.
            Tente outras palavras ou avalie a resposta para registrar a lacuna.
          </p>
        )}
        {changed && (
          <p className="chat-source-changed">
            Esta resposta usou uma versão anterior. Pergunte de novo para usar a
            versão atual.
          </p>
        )}
        {answer.answer.map((line, index) => {
          const source = answer.citations[line.citation - 1];
          return (
            <p key={index}>
              {line.text}{" "}
              {source && (
                <button
                  type="button"
                  onClick={() => onCite(source)}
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
          <strong>Fontes</strong>
          <ol>
            {answer.citations.map((source, index) => (
              <li key={source.href}>
                <p className="chat-source-title">
                  <FileText size={15} aria-hidden="true" />
                  <span>
                    [{index + 1}] {source.section[0] ?? "Documento"}
                  </span>
                </p>
                {source.section.length > 1 && (
                  <small>{source.section.slice(1).join(" › ")}</small>
                )}
                {source.revision !== undefined && source.publishedAt && (
                  <small>
                    Versão {source.revision}, publicada em{" "}
                    {date(source.publishedAt)}
                  </small>
                )}
                {source.changed && (
                  <p className="chat-source-changed">Esta fonte mudou</p>
                )}
                {(source.quotes ?? []).map((quote) => (
                  <blockquote key={quote}>{quote}</blockquote>
                ))}
                {source.pageId && (
                  <button
                    type="button"
                    onClick={() => onOpenDocument(source.pageId!)}
                  >
                    <ExternalLink size={14} aria-hidden="true" />{" "}
                    {source.changed ? "Abrir versão atual" : "Abrir documento"}
                  </button>
                )}
              </li>
            ))}
          </ol>
          {opened && (
            <aside aria-label="Fonte verificada" className="chat-citation">
              <button type="button" onClick={onClose}>
                Fechar fonte
              </button>
              <p>
                {opened.section.join(" › ")}
                {opened.changed ? " (versão usada na resposta)" : ""}
              </p>
              <blockquote>{opened.excerpt}</blockquote>
            </aside>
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
