import { ActionButton } from "./module-experience";
import "./sources.css";

type Option = { name: string; about: string; ready?: boolean };

// What the product offers and what it plans to. Nothing here turns anything
// on: the server refuses what is not released.
const catalog = {
  models: {
    title: "Quem pode escrever as respostas",
    options: [
      {
        name: "Ollama",
        about: "Modelo local. Perguntas e documentos não saem da máquina.",
        ready: true,
      },
      { name: "OpenAI", about: "Modelos GPT, com a sua chave." },
      { name: "Anthropic", about: "Modelos Claude, com a sua chave." },
      { name: "Google Gemini", about: "Modelos Gemini, com a sua chave." },
      { name: "Azure OpenAI", about: "Modelos GPT na sua conta Azure." },
      { name: "AWS Bedrock", about: "Modelos na sua conta AWS." },
      {
        name: "Compatível com OpenAI",
        about: "Outro serviço que siga o mesmo formato.",
      },
    ],
  },
  sources: {
    title: "De onde o conhecimento pode vir",
    options: [
      {
        name: "Arquivos",
        about: "PDF, Office, texto e transcrições. Envie em Fontes.",
        ready: true,
      },
      { name: "GitHub", about: "Repositório. Conecte em Fontes.", ready: true },
      {
        name: "Bucket do Google Cloud",
        about: "Pasta de arquivos. Conecte em Fontes.",
        ready: true,
      },
      {
        name: "Google Drive",
        about: "Pasta, com as transcrições do Meet. Conecte em Fontes.",
        ready: true,
      },
      { name: "SharePoint", about: "Bibliotecas de documentos." },
      { name: "OneDrive", about: "Pastas da Microsoft." },
      {
        name: "Transcrições do Teams",
        about: "Reuniões gravadas no Microsoft Teams.",
      },
      { name: "Confluence", about: "Espaços e páginas." },
      { name: "Notion", about: "Páginas e bases." },
      { name: "GitLab", about: "Repositório." },
      { name: "Bitbucket", about: "Repositório." },
      { name: "Amazon S3", about: "Pasta de arquivos." },
      { name: "Site", about: "Páginas públicas de um endereço." },
    ],
  },
  channels: {
    title: "Por onde a equipe pode conversar",
    options: [
      {
        name: "Chat web",
        about: "Aqui no produto, com a fonte ao lado da resposta.",
        ready: true,
      },
      { name: "WhatsApp", about: "Pela API oficial da Meta." },
      { name: "Microsoft Teams", about: "Conversa com um assistente." },
      { name: "Google Chat", about: "Conversa com um assistente." },
      { name: "Slack", about: "Conversa com um assistente." },
    ],
  },
} satisfies Record<string, { title: string; options: Option[] }>;

export const plannedSources = catalog.sources.options
  .filter((option: Option) => !option.ready)
  .map(({ name }) => name);

export function Options({ of }: { of: keyof typeof catalog }) {
  const { title, options }: { title: string; options: Option[] } = catalog[of];
  return (
    <section className="km-options" aria-labelledby={"km-options-" + of}>
      <h3 id={"km-options-" + of}>{title}</h3>
      <ul>
        {options.map(({ name, about, ready }) => (
          <li key={name} data-ready={!!ready}>
            <strong>{name}</strong>
            <p>{about}</p>
            {ready ? (
              <span className="km-source-state">Disponível</span>
            ) : (
              <>
                <span className="km-source-state">Ainda não disponível</span>
                <ActionButton disabled aria-label={"Configurar " + name}>
                  Configurar
                </ActionButton>
              </>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}
