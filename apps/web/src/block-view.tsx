import { Diagram, PrivateImage } from "./editor-visuals";

export const blockKinds = {
  text: "Texto",
  heading: "Título",
  list: "Lista",
  checklist: "Checklist",
  table: "Tabela",
  code: "Código",
  image: "Imagem",
  link: "Link",
  mermaid: "Mermaid",
  callout: "Destaque",
};
export type Kind = keyof typeof blockKinds;
export type Block = {
  id: string;
  kind: Kind;
  text: string;
  checked?: boolean;
  url?: string;
};
function Inline({ text }: { text: string }) {
  return (
    <>
      {text
        .split(/(\*\*[^*]+\*\*|\*[^*]+\*|`[^`]+`)/g)
        .map((part, index) =>
          part.startsWith("**") && part.endsWith("**") ? (
            <strong key={index}>{part.slice(2, -2)}</strong>
          ) : part.startsWith("*") && part.endsWith("*") ? (
            <em key={index}>{part.slice(1, -1)}</em>
          ) : part.startsWith("`") && part.endsWith("`") ? (
            <code key={index}>{part.slice(1, -1)}</code>
          ) : (
            part
          ),
        )}
    </>
  );
}

// The same reading in the document and in the editor. The text never becomes
// HTML, and an address only opens when it is https.
export function BlockView({ block, token }: { block: Block; token: string }) {
  const url = block.url?.startsWith("https://") ? block.url : undefined;
  if (block.kind === "heading") return <h4>{block.text}</h4>;
  if (block.kind === "list")
    return (
      <ul>
        {block.text.split("\n").map((line, index) => (
          <li key={index}>
            <Inline text={line} />
          </li>
        ))}
      </ul>
    );
  if (block.kind === "table")
    return (
      <div className="km-block-table">
        <table>
          <tbody>
            {block.text.split("\n").map((line, index) => (
              <tr key={index}>
                {line.split("|").map((cell, column) => (
                  <td key={column}>
                    <Inline text={cell.trim()} />
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    );
  if (block.kind === "checklist")
    return (
      <p>
        {block.checked ? "☑" : "☐"} <Inline text={block.text} />
      </p>
    );
  if (block.kind === "link" && url)
    return (
      <p>
        <a href={url} rel="noreferrer noopener">
          <Inline text={block.text} />
        </a>
      </p>
    );
  if (block.kind === "image")
    return block.url ? (
      <PrivateImage
        key={block.url}
        url={block.url}
        text={block.text}
        token={token}
      />
    ) : (
      <p>{block.text}</p>
    );
  if (block.kind === "mermaid")
    return <Diagram key={block.text} source={block.text} />;
  if (block.kind === "code")
    return (
      <pre>
        <code>{block.text}</code>
      </pre>
    );
  if (block.kind === "callout")
    return (
      <blockquote>
        <Inline text={block.text} />
      </blockquote>
    );
  return (
    <p>
      <Inline text={block.text} />
    </p>
  );
}
