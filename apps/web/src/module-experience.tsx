import { FirstSteps } from "./first-steps";
import {
  ArrowUpRight,
  BookOpen,
  CircleHelp,
  MessageCircle,
  Search,
} from "lucide-react";
import {
  useEffect,
  useState,
  type ButtonHTMLAttributes,
  type ReactNode,
} from "react";
import { ActionDrawer } from "./action-drawer";
import { ContextRail } from "./context-rail";
import { sourceStates } from "./source-states";
import type { Workspace } from "./workspace-navigation";

type ActionKind = "primary" | "secondary" | "ghost" | "icon" | "danger";
export function ActionButton({
  kind = "secondary",
  className = "",
  type = "button",
  ...props
}: ButtonHTMLAttributes<HTMLButtonElement> & { kind?: ActionKind }) {
  return (
    <button
      {...props}
      type={type}
      data-variant={kind}
      className={"km-ui-button " + className}
    />
  );
}

const topics = [
  [
    "Fontes",
    "A origem do conhecimento. Publique documentos na Wiki ou configure um conector para sincronizar conteúdo autorizado.",
  ],
  [
    "Espaços",
    "Organizam documentos e permissões. Crie um espaço para uma equipe ou assunto e revise o acesso antes de publicar.",
  ],
  [
    "Indexação",
    "Prepara documentos publicados para a pesquisa. Confira o estado da sincronização quando conteúdo recente ainda não aparece.",
  ],
  [
    "Embeddings",
    "Representam o significado do texto para a busca semântica. Use o modelo aprovado e confira a compatibilidade antes de reindexar.",
  ],
  [
    "Modelos",
    "Geram respostas no Chat. Valide a conexão, avalie o perfil e siga a política de ativação da empresa.",
  ],
  [
    "Citações",
    "Abrem o trecho e a versão usados na resposta. Confira a fonte antes de aplicar uma orientação.",
  ],
  [
    "Conectores",
    "Importam conteúdo de serviços externos. Use a menor permissão necessária e valide a conexão antes de sincronizar.",
  ],
  [
    "Lacunas de conhecimento",
    "Quando o Chat não souber responder, envie a pergunta a quem conhece o assunto. A resposta vira um rascunho e entra na base depois da aprovação.",
  ],
  [
    "Permissões",
    "Definem quem pode ler, editar ou administrar. Para delegar um papel, use a área de permissões com MFA reforçado.",
  ],
  [
    "Canais",
    "Levam o Chat a integrações autorizadas. Crie a instalação, valide a conexão e vincule sua identidade antes de usar.",
  ],
  [
    "Notificações",
    "Reúnem avisos e eventos de segurança da sua conta. Abra os itens para revisar e marcar como lidos.",
  ],
  [
    "Conta e acesso",
    "Gerencie sessões, autenticação e identidade. Use somente convites e provedores da sua empresa.",
  ],
] as const;

export function Help({ initial = "" }: { initial?: string }) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState(initial);
  const normalize = (value: string) =>
    value
      .normalize("NFD")
      .replace(/\p{Diacritic}/gu, "")
      .toLowerCase();
  const visible = topics.filter(([title, body]) =>
    normalize(title + " " + body).includes(normalize(query.trim())),
  );
  return (
    <>
      <ActionButton
        type="button"
        kind="ghost"
        className="km-ghost"
        aria-label="Central de ajuda"
        title="Central de ajuda"
        onClick={() => {
          setQuery(initial);
          setOpen(true);
        }}
      >
        <CircleHelp size={16} aria-hidden="true" /> <span>Ajuda</span>
      </ActionButton>
      {open && (
        <ActionDrawer title="Central de ajuda" onClose={() => setOpen(false)}>
          <label className="km-help-search">
            <Search size={16} aria-hidden="true" /> Buscar na ajuda
            <input
              value={query}
              onChange={(event) => setQuery(event.currentTarget.value)}
            />
          </label>
          {!visible.length && (
            <p role="status">
              Nenhum tema encontrado. Tente “fontes”, “modelo” ou “acesso”.
            </p>
          )}
          {visible.map(([title, body]) => (
            <details key={title}>
              <summary>{title}</summary>
              <p>{body}</p>
            </details>
          ))}
          <a
            href="https://github.com/giovanimarin/knowledge-manager#readme"
            target="_blank"
            rel="noreferrer"
          >
            Documentação do Knowledge Manager
          </a>
        </ActionDrawer>
      )}
    </>
  );
}

export function TaskDrawer({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <ActionButton
        type="button"
        kind="primary"
        className="km-primary-action"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        {title}
        <ArrowUpRight size={15} aria-hidden="true" />
      </ActionButton>
      {open && (
        <ActionDrawer title={title} onClose={() => setOpen(false)}>
          {children}
        </ActionDrawer>
      )}
    </>
  );
}

export type ModulePane = {
  id: string;
  title: string;
  group?: string;
  description: string;
};
const advanced = "Avançado";
export function ModuleLayout({
  title,
  items,
  active,
  onChange,
  children,
}: {
  title: string;
  items: readonly ModulePane[];
  active: string;
  onChange: (id: string) => void;
  children: ReactNode;
}) {
  const item = items.find((entry) => entry.id === active) ?? items[0];
  const list = (entries: readonly ModulePane[]) =>
    entries.map((entry, index) => (
      <div key={entry.id}>
        {entry.group &&
          entry.group !== advanced &&
          entry.group !== entries[index - 1]?.group && (
            <p className="km-rail-label">{entry.group}</p>
          )}
        <button
          type="button"
          aria-current={entry.id === active ? "page" : undefined}
          onClick={() => onChange(entry.id)}
        >
          {entry.title}
        </button>
      </div>
    ));
  const technical = items.filter(({ group }) => group === advanced);
  return (
    <div className="km-module-layout">
      <ContextRail title={title}>
        {list(items.filter(({ group }) => group !== advanced))}
        {!!technical.length && (
          <details open={item?.group === advanced || undefined}>
            <summary>{advanced}</summary>
            {list(technical)}
          </details>
        )}
      </ContextRail>
      <section className="km-module-content" aria-label={title}>
        <header className="km-module-heading">
          <div>
            <p className="km-module-path">
              {title} / {item?.group ?? item?.title}
            </p>
            <h2>{item?.title}</h2>
            <p>{item?.description}</p>
          </div>
          <Help />
        </header>
        {children}
      </section>
    </div>
  );
}

type Document = {
  id: string;
  title: string;
  updated_at?: string;
  published: boolean;
};
type Source = { id: string; title: string; state: string };
export function ValueHome({
  token,
  name,
  admin,
  onNavigate,
  onAddKnowledge,
  onInvite,
  openDocument,
}: {
  token: string;
  name: string;
  admin: boolean;
  onInvite: () => void;
  onNavigate: (module: Workspace) => void;
  onAddKnowledge: () => void;
  openDocument: (id: string) => void;
}) {
  const [documents, setDocuments] = useState<Document[]>();
  const [sources, setSources] = useState<Source[]>();
  const [mayAdd, setMayAdd] = useState(false);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    async function load<T>(path: string, set: (result: T) => void) {
      try {
        const response = await fetch("/v1" + path, {
          headers: { Authorization: "Bearer " + token },
          signal: controller.signal,
        });
        if (!response.ok) throw new Error();
        const value = (await response.json()) as T;
        if (!controller.signal.aborted) set(value);
      } catch {
        if (!controller.signal.aborted) setFailed(true);
      }
    }
    void load<Document[]>("/wiki/pages", setDocuments);
    void load<{ sources: Source[]; spaces: { upload: boolean }[] }>(
      "/sources",
      (result) => {
        setSources(result.sources);
        // An organization without spaces creates the first one on the way.
        setMayAdd(
          result.spaces.some(({ upload }) => upload) ||
            (admin && !result.spaces.length),
        );
      },
    );
    return () => controller.abort();
  }, [token, admin, attempt]);

  return (
    <div className="km-home">
      <ContextRail title="Início">
        <button type="button" onClick={() => onNavigate("chat")}>
          <MessageCircle size={16} /> Abrir Chat
        </button>
        <button type="button" onClick={() => onNavigate("wiki")}>
          <BookOpen size={16} /> Explorar Wiki
        </button>
        <button type="button" onClick={() => onNavigate("knowledge")}>
          Gerenciar conhecimento
        </button>
        <Help />
      </ContextRail>
      <section className="km-module-content" aria-label="Início">
        <header className="km-module-heading">
          <div>
            <p className="km-module-path">Início</p>
            <h2>Olá, {name.split(" ")[0]}</h2>
            <p>Encontre orientações e retome o trabalho da sua equipe.</p>
          </div>
        </header>
        {documents && sources && (
          <FirstSteps
            token={token}
            admin={admin}
            // A draft is not used in answers yet.
            hasKnowledge={
              documents.some(({ published }) => published) || sources.length > 0
            }
            mayAdd={mayAdd}
            onNavigate={onNavigate}
            onAddKnowledge={onAddKnowledge}
            onInvite={onInvite}
          />
        )}
        <div className="km-value-command">
          <MessageCircle size={22} />
          <div>
            <h3>Pergunte ao conhecimento da empresa</h3>
            <p>
              Consulte as fontes que você pode acessar e confira as citações nas
              respostas.
            </p>
          </div>
          <button
            type="button"
            className="km-primary-action"
            onClick={() => onNavigate("chat")}
          >
            Abrir Chat
          </button>
          {mayAdd && (
            <button type="button" onClick={onAddKnowledge}>
              Adicionar conhecimento
            </button>
          )}
        </div>
        {failed && (
          <p role="alert">
            Alguns dados estão indisponíveis.{" "}
            <button
              type="button"
              onClick={() => {
                setFailed(false);
                setAttempt(attempt + 1);
              }}
            >
              Tentar novamente
            </button>
          </p>
        )}
        <div className="km-value-grid">
          <section aria-label="Documentos atualizados recentemente">
            <h3>Documentos atualizados recentemente</h3>
            {documents ? (
              documents.length ? (
                <ul className="km-value-list">
                  {documents.slice(0, 6).map((doc) => (
                    <li key={doc.id}>
                      <button
                        type="button"
                        onClick={() => openDocument(doc.id)}
                      >
                        <BookOpen size={15} />
                        {doc.title}
                        {doc.updated_at && (
                          <time dateTime={doc.updated_at}>
                            {new Date(doc.updated_at).toLocaleDateString(
                              "pt-BR",
                            )}
                          </time>
                        )}
                        <ArrowUpRight size={14} />
                      </button>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>
                  Nenhum documento está disponível para você. Abra a Wiki ou
                  peça acesso a um espaço.
                </p>
              )
            ) : (
              !failed && (
                <p className="km-skeleton" role="status">
                  Carregando documentos…
                </p>
              )
            )}
          </section>
          <section aria-label="Fontes de conhecimento">
            <h3>Fontes de conhecimento</h3>
            {sources ? (
              sources.length ? (
                <ul className="km-value-list">
                  {sources.slice(0, 6).map((source) => (
                    <li key={source.id}>
                      {source.title}
                      <small>{sourceStates[source.state]}</small>
                    </li>
                  ))}
                </ul>
              ) : (
                <p>
                  Envie um arquivo ou conecte uma fonte para o Chat responder
                  com ela.
                </p>
              )
            ) : (
              !failed && (
                <p className="km-skeleton" role="status">
                  Carregando fontes…
                </p>
              )
            )}
            <button
              type="button"
              className="km-ghost"
              onClick={() => onNavigate("knowledge")}
            >
              Abrir conhecimento
            </button>
          </section>
        </div>
      </section>
    </div>
  );
}

export const modulePanes = {
  knowledge: [
    {
      id: "sources",
      title: "Fontes",
      description: "Adicione conhecimento e acompanhe o estado de cada origem.",
    },
    {
      id: "gaps",
      title: "Lacunas de conhecimento",
      description:
        "Perguntas que o Chat não soube responder. A resposta aprovada entra na base.",
    },
    {
      id: "overview",
      title: "Visão geral",
      group: "Inteligência",
      description: "Veja como o conteúdo publicado chega à busca e ao Chat.",
    },
    {
      id: "questions",
      title: "Perguntas frequentes",
      group: "Inteligência",
      description: "Organize respostas recorrentes para uso pela equipe.",
    },
    {
      id: "quality",
      title: "Qualidade e cobertura",
      group: "Inteligência",
      description: "Entenda o alcance das fontes que sustentam as respostas.",
    },
    {
      id: "opportunities",
      title: "Oportunidades de melhoria",
      group: "Inteligência",
      description:
        "Transforme dúvidas recorrentes em melhorias nos documentos.",
    },
    {
      id: "internal",
      title: "Documentos internos",
      group: "Fontes",
      description: "Publique na Wiki e registre fontes no espaço autorizado.",
    },
    {
      id: "external",
      title: "Conectores externos",
      group: "Avançado",
      description: "Veja quais origens podem ser conectadas.",
    },
    {
      id: "index",
      title: "Indexação e sincronização",
      group: "Avançado",
      description: "Acompanhe a preparação de conteúdo para a pesquisa.",
    },
    {
      id: "models",
      title: "Modelos de IA",
      group: "Avançado",
      description:
        "Veja, cadastre e teste os modelos que escrevem as respostas.",
    },
    {
      id: "embeddings",
      title: "Embeddings",
      group: "Avançado",
      description: "Entenda como a instalação prepara a busca por significado.",
    },
    {
      id: "evaluation",
      title: "Avaliação",
      group: "Avançado",
      description:
        "Avalie, revise e ative perfis de acordo com a política existente.",
    },
  ],
  channels: [
    {
      id: "links",
      title: "Vínculos pessoais",
      description:
        "Vincule sua conta aos canais disponíveis e revise acessos ativos.",
    },
    {
      id: "installations",
      title: "Integrações",
      description: "Veja por onde a equipe pode conversar com o conhecimento.",
    },
    {
      id: "preferences",
      title: "Preferências",
      description: "Escolha como acompanhar os avisos da sua conta.",
    },
  ],
  company: [
    {
      id: "members",
      title: "Colaboradores",
      description:
        "Convide pessoas, revise acessos e acompanhe o estado das contas.",
    },
    {
      id: "groups",
      title: "Grupos",
      description:
        "Organize colaboradores para aplicar permissões em conjunto.",
    },
    {
      id: "roles",
      title: "Permissões",
      description:
        "Revise papéis e conceda apenas permissões que você pode delegar.",
    },
    {
      id: "security",
      title: "Segurança",
      description: "Defina MFA e limites de sessões da organização.",
    },
    {
      id: "settings",
      title: "Configurações",
      description: "Revise o plano, os limites e a identidade visual.",
    },
    {
      id: "billing",
      title: "Plano e faturas",
      description: "Veja o plano, o uso, as faturas e a situação da empresa.",
    },
    {
      id: "recovery",
      title: "Recuperar do backup",
      description:
        "Traga de volta páginas e arquivos da empresa, como rascunho.",
    },
    {
      id: "audit",
      title: "Auditoria",
      description:
        "Consulte eventos e resultados das operações administrativas.",
    },
  ],
  account: [
    {
      id: "profile",
      title: "Perfil",
      description:
        "Veja sua identidade e compartilhe o endereço da organização.",
    },
    {
      id: "security",
      title: "Autenticação e sessões",
      description:
        "Proteja a conta com MFA e revogue sessões quando necessário.",
    },
    {
      id: "federation",
      title: "Acesso federado",
      description: "Gerencie o vínculo com o provedor corporativo.",
    },
  ],
  platform: [
    {
      id: "companies",
      title: "Empresas e operações",
      description:
        "Consulte empresas, auditoria e solicitações conforme a autorização de plataforma.",
    },
  ],
  notifications: [
    {
      id: "inbox",
      title: "Avisos",
      description:
        "Acompanhe os avisos e personalize quais tipos de evento deseja receber.",
    },
    {
      id: "preferences",
      title: "Preferências",
      description:
        "Personalize os avisos de publicação, sincronização e outros eventos.",
    },
  ],
} as const;

type EmbeddingProfile = {
  version: number;
  model: string;
  dimension: number;
  state: string;
};
export function EmbeddingOverview({
  request,
}: {
  request: <T>(path: string) => Promise<T>;
}) {
  const [profiles, setProfiles] = useState<EmbeddingProfile[]>();
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    let active = true;
    void request<EmbeddingProfile[]>("/ingestion/profiles").then(
      (result) => {
        if (active) setProfiles(result);
      },
      () => {
        if (active) setFailed(true);
      },
    );
    return () => {
      active = false;
    };
  }, [request, attempt]);
  return (
    <>
      <p>
        Embeddings representam o significado do texto para a pesquisa. Consulte
        o perfil ativo antes de alterar a instalação.
      </p>
      {failed ? (
        <p role="alert">
          Os perfis não puderam ser consultados.{" "}
          <button
            type="button"
            onClick={() => {
              setFailed(false);
              setAttempt(attempt + 1);
            }}
          >
            Tentar novamente
          </button>
        </p>
      ) : !profiles ? (
        <p className="km-skeleton" role="status">
          Carregando perfis…
        </p>
      ) : !profiles.length ? (
        <p>
          Nenhum perfil foi registrado. Confira a configuração da instalação
          antes de usar a busca semântica.
        </p>
      ) : (
        <div className="km-table-scroll">
          <table className="km-data-table">
            <thead>
              <tr>
                <th>Versão</th>
                <th>Modelo</th>
                <th>Dimensão</th>
                <th>Estado</th>
              </tr>
            </thead>
            <tbody>
              {profiles.map((item) => (
                <tr key={item.version}>
                  <td>{item.version}</td>
                  <td>{item.model}</td>
                  <td>{item.dimension}</td>
                  <td>{item.state}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
