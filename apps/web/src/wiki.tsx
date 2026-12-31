import { DocumentSituation } from "./document-history";
import { Publication } from "./publication";
import { Refusal } from "./problem";
import { request } from "./step-up";
import { ActionDrawer } from "./action-drawer";
import {
  BookOpen,
  FileText,
  Folder,
  Search,
  Star,
  Clock3,
  Plus,
} from "lucide-react";
import { ContextRail } from "./context-rail";
import "./wiki-layout.css";
import { CollaborativeEditor } from "./collaborative-editor";
import { BlockView, type Block } from "./block-view";
import { PlainForm } from "./plain-form";
import { WikiTransfer } from "./wiki-transfer";
import { useEffect, useRef, useState, type FormEvent } from "react";

type Space = { id: string; title: string };
type Summary = {
  id: string;
  title: string;
  parent_id: string | null;
  position: number;
  space_id: string | null;
  snippet: string | null;
  published?: boolean;
};
type Page = Summary & {
  content: string;
  revision: number;
  tags: string[];
  blocks: Block[];
};
type Comment = {
  id: string;
  body: string;
  resolved: boolean;
  anchor: string | null;
  orphaned: boolean;
  deleted: boolean;
  root_id: string | null;
  editable: boolean;
  history: { at: string; body: string; resolved: boolean }[];
};
type Attachment = {
  id: string;
  filename: string;
  scan_state: string;
  content_type: string;
};
const relationNames: Record<string, string> = {
  reference: "Referência",
  dependency: "Dependência",
  complement: "Complemento",
  replacement: "Substituição",
};
type Relation = {
  id: string;
  kind: string;
  broken: boolean;
  source_id: string;
  target_id: string;
};

function CollaborationPanel(props: {
  pageId: string;
  spaceId: string | null;
  token: string;
  onSaved: (revision: number) => void;
}) {
  const [opened, setOpened] = useState(false);
  return opened ? (
    <CollaborativeEditor {...props} />
  ) : (
    <button type="button" onClick={() => setOpened(true)}>
      Conectar ao editor
    </button>
  );
}

// The server repeats the decision in every operation.
function useWikiPermission(
  token: string,
  scope: string,
  action = "content.edit",
) {
  const [result, setResult] = useState<{
    token: string;
    scope: string;
    access: "allowed" | "denied" | "unavailable";
  }>();
  useEffect(() => {
    if (!scope) return;
    const controller = new AbortController();
    void fetch("/v1/access/check", {
      method: "POST",
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        action,
        ...(scope === "organization" ? {} : { resourceId: scope }),
      }),
      signal: AbortSignal.any([controller.signal, AbortSignal.timeout(7000)]),
    })
      .then(async (response) => {
        if (!response.ok) throw new Error();
        const result: { allowed: boolean } = await response.json();
        if (!controller.signal.aborted)
          setResult({
            token,
            scope,
            access: result.allowed === true ? "allowed" : "denied",
          });
      })
      .catch(() => {
        if (!controller.signal.aborted)
          setResult({ token, scope, access: "unavailable" });
      });
    return () => controller.abort();
  }, [scope, token, action]);

  return result?.token === token && result.scope === scope
    ? result.access
    : "loading";
}

function readShelf(key: string): string[] {
  try {
    const values: unknown = JSON.parse(localStorage.getItem(key) ?? "[]");
    return Array.isArray(values)
      ? values.filter((id): id is string => typeof id === "string").slice(0, 40)
      : [];
  } catch {
    return [];
  }
}

function saveShelf(key: string, ids: string[]) {
  try {
    localStorage.setItem(key, JSON.stringify(ids));
  } catch {
    // The current view still works if browser storage is disabled.
  }
}

export function Wiki({
  token,
  onPermissions,
  shelfKey,
  initialDocument,
}: {
  token: string;
  onPermissions?: () => void;
  shelfKey: string;
  initialDocument?: string;
}) {
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [pages, setPages] = useState<Summary[]>([]);
  const [shelf, setShelf] = useState<"library" | "favorites" | "recent">(
    "library",
  );
  const [favorites, setFavorites] = useState(() =>
    readShelf(shelfKey + ".favorites"),
  );
  const [recent, setRecent] = useState(() => readShelf(shelfKey + ".recent"));
  const [loadingLibrary, setLoadingLibrary] = useState(true);
  const opened = useRef(0);

  const [current, setCurrent] = useState<Page>();
  const [comments, setComments] = useState<Comment[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [publications, setPublications] = useState(0);
  const [replaced, setReplaced] = useState(false);
  const [published, setPublished] = useState("");
  const [relations, setRelations] = useState<Relation[]>([]);
  const [space, setSpace] = useState("");
  const spaceAccess = useWikiPermission(token, "organization");
  const documentAccess = useWikiPermission(token, space);
  const spaceControl = useWikiPermission(token, space, "content.acl.manage");
  const pageAccess = useWikiPermission(token, current?.id ?? "");
  const [saved, setSaved] = useState<{ id: string; revision: number }>();
  const [renaming, setRenaming] = useState(false);
  const [notice, setNotice] = useState("");
  useEffect(() => {
    if (!notice) return;
    const dismiss = setTimeout(() => setNotice(""), 4000);
    return () => clearTimeout(dismiss);
  }, [notice]);
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [trash, setTrash] = useState<
    { id: string; kind: string; title: string | null; deleted_at: string }[]
  >([]);
  const [showTrash, setShowTrash] = useState(false);
  const [creatingSpace, setCreatingSpace] = useState(false);
  const [transferOpen, setTransferOpen] = useState(false);
  const [drawer, setDrawer] = useState<"Comentários" | "Anexos" | "Relações">();

  const [preview, setPreview] = useState<string>();
  const dragged = useRef<string | null>(null);

  async function call<T>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    const response = await request(
      "/v1/wiki" + path,
      {
        method,
        headers: {
          Authorization: "Bearer " + token,
          "Content-Type": "application/json",
        },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      },
      7000,
    );
    if (!response.ok)
      throw new Refusal(
        response.status,
        response.status === 409
          ? "O documento mudou. Abra-o novamente."
          : path === "/spaces" && method === "POST"
            ? "Não foi possível criar o espaço. Confira o nome e peça a revisão da permissão de edição se o acesso mudou."
            : "Operação indisponível para este acesso.",
      );
    return (await response.json()) as T;
  }
  function attempt(action: () => Promise<void>) {
    setError("");
    void action().catch((error: Error) => setError(error.message));
  }
  async function browse(scope = space, term = query) {
    const params = new URLSearchParams();
    if (scope) params.set("spaceId", scope);
    if (term) params.set("q", term);
    setPages(await call<Summary[]>("/pages?" + params));
  }
  async function open(id: string) {
    const request = ++opened.current;
    if (current?.id !== id) {
      setCurrent(undefined);
      setDrawer(undefined);
      setPreview(undefined);
      setComments([]);
      setAttachments([]);
      setRelations([]);
    }
    const base = "/pages/" + id;
    const [page, comments, attachments, relations] = await Promise.all([
      call<Page>(base),
      call<Comment[]>(base + "/comments"),
      call<Attachment[]>(base + "/attachments"),
      call<Relation[]>(base + "/relations"),
    ]);
    if (opened.current !== request) return;
    setCurrent(page);
    const visited = [id, ...recent.filter((entry) => entry !== id)].slice(
      0,
      40,
    );
    setRecent(visited);
    saveShelf(shelfKey + ".recent", visited);
    setComments(comments);
    setAttachments(attachments);
    setRelations(relations);
  }
  // Follows what the editor saved, without closing anything on the screen.
  useEffect(() => {
    if (
      !saved ||
      !current ||
      saved.id !== current.id ||
      saved.revision <= current.revision
    )
      return;
    const timer = setTimeout(
      () =>
        attempt(async () => {
          const page = await call<Page>("/pages/" + saved.id);
          setCurrent((shown) =>
            shown?.id === page.id && page.revision > shown.revision
              ? page
              : shown,
          );
          if (page.title !== current.title) await browse();
        }),
      500,
    );
    return () => clearTimeout(timer);
  }, [saved, current?.id, current?.revision]);
  useEffect(() => {
    if (initialDocument) attempt(() => open(initialDocument));
  }, [initialDocument]);

  function submit(
    event: FormEvent<HTMLFormElement>,
    action: (form: FormData) => Promise<void>,
  ) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    attempt(() => action(form));
  }
  useEffect(() => {
    const abort = new AbortController();
    void Promise.all(
      ["/spaces", "/pages"].map(async (path) => {
        const result = await fetch("/v1/wiki" + path, {
          headers: { Authorization: "Bearer " + token },
          signal: abort.signal,
        });
        if (!result.ok) throw new Error("Não foi possível abrir a wiki.");
        return await result.json();
      }),
    )
      .then(([spaces, pages]) => {
        if (!abort.signal.aborted) {
          setSpaces(spaces as Space[]);
          setPages(pages as Summary[]);
        }
      })
      .catch(() => {
        if (!abort.signal.aborted) setError("Não foi possível abrir a wiki.");
      })
      .finally(() => {
        if (!abort.signal.aborted) setLoadingLibrary(false);
      });
    return () => abort.abort();
  }, [token]);

  function tree(parent: string | null) {
    const children = pages.filter(
      (page) =>
        page.parent_id === parent ||
        (parent === null && !pages.some((node) => node.id === page.parent_id)),
    );
    return children.length ? (
      <ul>
        {children
          .sort((a, b) => a.position - b.position)
          .map((page) => (
            <li key={page.id}>
              <button
                aria-current={current?.id === page.id ? "true" : undefined}
                draggable
                onDragStart={() => {
                  dragged.current = page.id;
                }}
                onDragEnd={() => {
                  dragged.current = null;
                }}
                onDragOver={(event) => {
                  if (dragged.current && page.space_id) event.preventDefault();
                }}
                onDrop={(event) => {
                  event.preventDefault();
                  const source = dragged.current;
                  dragged.current = null;
                  if (source && source !== page.id && page.space_id)
                    attempt(async () => {
                      await call("/pages/" + source + "/move", "POST", {
                        spaceId: page.space_id,
                        parentId: page.id,
                      });
                      await browse();
                    });
                }}
                onClick={() => attempt(() => open(page.id))}
              >
                <FileText size={15} aria-hidden="true" />
                <span>{page.title}</span>
              </button>
              {page.snippet && <p>{page.snippet}</p>}
              {tree(page.id)}
            </li>
          ))}
      </ul>
    ) : null;
  }

  function changeShelf(view: typeof shelf, scope = "") {
    opened.current++;
    setCurrent(undefined);
    setDrawer(undefined);
    setShelf(view);
    setSpace(scope);
    setQuery("");
    attempt(() => browse(scope, ""));
  }

  const scopeName = spaces.find((item) => item.id === space)?.title;
  const libraryTitle =
    shelf === "favorites"
      ? "Favoritos"
      : shelf === "recent"
        ? "Recentes"
        : (scopeName ?? "Biblioteca");
  const rows =
    shelf === "library"
      ? pages.filter(
          (page) =>
            query ||
            !page.parent_id ||
            !pages.some((entry) => entry.id === page.parent_id),
        )
      : (shelf === "favorites" ? favorites : recent)
          .map((id) => pages.find((page) => page.id === id))
          .filter((page): page is Summary => Boolean(page));

  return (
    <section className="km-wiki" aria-labelledby="wiki-title">
      <h2 id="wiki-title" className="km-visually-hidden">
        Wiki
      </h2>
      {error && !creatingSpace && !renaming && !drawer && (
        <p role="alert">{error}</p>
      )}
      {notice && (
        <p className="km-v2-toast" role="status">
          {notice}
        </p>
      )}
      <div className="km-wiki-layout">
        <ContextRail title="Biblioteca">
          <div className="km-rail-actions">
            <button
              type="button"
              aria-pressed={shelf === "favorites"}
              onClick={() => changeShelf("favorites")}
            >
              <Star size={15} aria-hidden="true" /> Favoritos
            </button>
            <button
              type="button"
              aria-pressed={shelf === "recent"}
              onClick={() => changeShelf("recent")}
            >
              <Clock3 size={15} aria-hidden="true" /> Recentes
            </button>
          </div>
          <form
            className="km-context-search"
            onSubmit={(event) =>
              submit(event, async () => {
                setShelf("library");
                opened.current++;
                setCurrent(undefined);
                await browse();
              })
            }
          >
            <label>
              <span className="km-visually-hidden">Buscar documentos</span>
              <input
                id="km-wiki-search"
                placeholder="Buscar na Wiki"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <button
              className="km-inline-search"
              aria-label="Buscar"
              title="Buscar"
            >
              <Search size={15} aria-hidden="true" />
            </button>
          </form>
          <p className="km-rail-label">Espaços</p>
          <ul className="km-space-list">
            <li>
              <button
                type="button"
                aria-pressed={!space && shelf === "library"}
                onClick={() => changeShelf("library")}
              >
                <BookOpen size={15} aria-hidden="true" /> Todos os espaços
              </button>
            </li>
            {spaces.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  aria-pressed={space === item.id}
                  onClick={() => changeShelf("library", item.id)}
                >
                  <Folder size={15} aria-hidden="true" />
                  <span>{item.title}</span>
                </button>
              </li>
            ))}
          </ul>
          {pages.length > 0 && shelf === "library" && (
            <div className="km-document-tree">{tree(null)}</div>
          )}
          {spaceAccess === "allowed" && (
            <button
              type="button"
              className="km-rail-create"
              aria-haspopup="dialog"
              onClick={() => setCreatingSpace(true)}
            >
              <Plus size={15} aria-hidden="true" /> Novo espaço
            </button>
          )}
        </ContextRail>
        <div className="km-wiki-document">
          <nav className="km-breadcrumb" aria-label="Localização">
            <button
              type="button"
              aria-label="Voltar à biblioteca"
              onClick={() => changeShelf("library")}
            >
              Wiki
            </button>
            <span aria-hidden="true">/</span>
            <span>
              {current
                ? (spaces.find((item) => item.id === current.space_id)?.title ??
                  "Biblioteca")
                : libraryTitle}
            </span>
            {current && (
              <>
                <span aria-hidden="true">/</span>
                <span aria-current="page">{current.title}</span>
              </>
            )}
          </nav>
          <header className="km-view-header">
            <div>
              {!current && <h3>{libraryTitle}</h3>}
              {!current && (
                <p>
                  {shelf === "library"
                    ? "Biblioteca de conhecimento"
                    : shelf === "favorites"
                      ? "Documentos salvos neste navegador"
                      : "Documentos abertos neste navegador"}
                </p>
              )}
            </div>
            <div className="km-view-actions">
              {(space || current) && (
                <button
                  type="button"
                  aria-haspopup="dialog"
                  onClick={() => setTransferOpen(true)}
                >
                  Importação e exportação
                </button>
              )}
              {!current && scopeName && documentAccess === "allowed" && (
                <button
                  type="button"
                  aria-haspopup="dialog"
                  onClick={() => setRenaming(true)}
                >
                  Renomear espaço
                </button>
              )}
              {!current && scopeName && spaceControl === "allowed" && (
                <button
                  type="button"
                  onClick={() => {
                    if (
                      window.confirm(
                        `Mover o espaço “${scopeName}” e todos os documentos dele para a lixeira? Ele pode ser restaurado depois.`,
                      )
                    )
                      attempt(async () => {
                        await call("/spaces/" + space, "DELETE");
                        setNotice("Espaço enviado para a lixeira.");
                        setShelf("library");
                        setSpace("");
                        setQuery("");
                        setPages([]);
                        await browse("", "");
                        setSpaces(await call<Space[]>("/spaces"));
                        if (showTrash) setTrash(await call("/trash"));
                      });
                  }}
                >
                  Excluir espaço
                </button>
              )}
              <button
                onClick={() =>
                  attempt(async () => {
                    setTrash(await call("/trash"));
                    setShowTrash(true);
                  })
                }
              >
                Abrir lixeira
              </button>
            </div>
          </header>
          {showTrash && (
            <section aria-label="Lixeira">
              <h3>Lixeira</h3>
              <button onClick={() => setShowTrash(false)}>
                Fechar lixeira
              </button>
              {!trash.length && <p>Nenhum item visível.</p>}
              <ul>
                {trash.map((item) => (
                  <li key={item.id}>
                    {item.kind === "space" ? "Espaço" : "Documento"} ·{" "}
                    {item.title ?? "título disponível só para quem pode ler"}
                    <button
                      onClick={() =>
                        attempt(async () => {
                          await call("/trash/" + item.id + "/restore", "POST", {
                            kind: item.kind,
                          }).catch((error: unknown) => {
                            if (
                              item.kind === "page" &&
                              error instanceof Refusal &&
                              error.status === 404
                            )
                              throw new Error(
                                "Não foi possível restaurar. Se o espaço ou o documento acima deste também está na lixeira, restaure-o primeiro.",
                              );
                            throw error;
                          });
                          setTrash(await call("/trash"));
                          setSpaces(await call("/spaces"));
                          await browse();
                        })
                      }
                    >
                      Restaurar
                    </button>
                    <button
                      onClick={() => {
                        if (window.confirm("Purgar definitivamente este item?"))
                          attempt(async () => {
                            await call("/trash/" + item.id + "/purge", "POST", {
                              kind: item.kind,
                              confirm: item.id,
                            });
                            setTrash(await call("/trash"));
                          });
                      }}
                    >
                      Purgar definitivamente
                    </button>
                  </li>
                ))}
              </ul>
            </section>
          )}
          {spaceAccess === "denied" && (
            <div className="km-empty" aria-label="Permissão para criar espaços">
              <strong>Criação de espaços indisponível</strong>
              <p>
                Para criar espaços, solicite a uma pessoa autorizada um papel
                com a permissão de editar conteúdo na empresa.
              </p>
              {onPermissions && (
                <button type="button" onClick={onPermissions}>
                  Ver permissões da empresa
                </button>
              )}
            </div>
          )}
          {spaceAccess === "unavailable" && (
            <p role="alert">
              Não foi possível verificar as permissões da Wiki. Recarregue a
              página para tentar novamente.
            </p>
          )}
          {spaceAccess === "loading" && (
            <p className="km-skeleton" role="status">
              Verificando permissões da Wiki…
            </p>
          )}
          {creatingSpace && spaceAccess === "allowed" && (
            <ActionDrawer
              title="Novo espaço"
              onClose={() => setCreatingSpace(false)}
            >
              {error && <p role="alert">{error}</p>}
              <form
                onSubmit={(event) => {
                  submit(event, async (form) => {
                    const created = await call<{ id: string }>(
                      "/spaces",
                      "POST",
                      { title: form.get("title") },
                    );
                    setCreatingSpace(false);
                    setNotice("Espaço criado.");
                    setSpaces(await call<Space[]>("/spaces"));
                    setShelf("library");
                    setSpace(created.id);
                    setQuery("");
                    await browse(created.id, "");
                  });
                }}
              >
                <label>
                  Nome do espaço <input name="title" required maxLength={160} />
                </label>
                <button>Criar espaço</button>
              </form>
            </ActionDrawer>
          )}
          {renaming && scopeName && documentAccess === "allowed" && (
            <ActionDrawer
              title="Renomear espaço"
              onClose={() => setRenaming(false)}
            >
              {error && <p role="alert">{error}</p>}
              <form
                onSubmit={(event) =>
                  submit(event, async (form) => {
                    await call("/spaces/" + space, "PATCH", {
                      title: form.get("title"),
                    });
                    setRenaming(false);
                    setNotice("Espaço renomeado.");
                    setSpaces(await call<Space[]>("/spaces"));
                  })
                }
              >
                <label>
                  Novo nome{" "}
                  <input
                    name="title"
                    defaultValue={scopeName}
                    required
                    maxLength={160}
                  />
                </label>
                <button>Salvar nome</button>
              </form>
            </ActionDrawer>
          )}
          {space && documentAccess === "allowed" && (
            <details>
              <summary>Criar documento</summary>
              <form
                onSubmit={(event) =>
                  submit(event, async (form) => {
                    const result = await call<{ id: string }>(
                      "/pages",
                      "POST",
                      {
                        title: form.get("title"),
                        content: form.get("content"),
                        spaceId: space,
                      },
                    );
                    await browse();
                    await open(result.id);
                  })
                }
              >
                <label>
                  Título <input name="title" required maxLength={160} />
                </label>
                <label>
                  Conteúdo <textarea name="content" maxLength={50000} />
                </label>
                <button>Criar documento</button>
              </form>
            </details>
          )}
          {!current &&
            (loadingLibrary ? (
              <div className="km-loading-library" role="status">
                Carregando biblioteca…
              </div>
            ) : rows.length ? (
              <ul className="km-library-rows" aria-label={libraryTitle}>
                {rows.map((page) => (
                  <li key={page.id}>
                    <button
                      type="button"
                      aria-label={"Abrir " + page.title}
                      onClick={() => attempt(() => open(page.id))}
                    >
                      <FileText size={17} aria-hidden="true" />
                      <span>
                        <strong>{page.title}</strong>
                        {!page.published && <small>Rascunho</small>}
                        {page.snippet && <small>{page.snippet}</small>}
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="km-module-empty">
                <BookOpen size={26} aria-hidden="true" />
                <strong>
                  {shelf === "favorites"
                    ? "Nenhum favorito ainda"
                    : shelf === "recent"
                      ? "Nenhum documento recente"
                      : "Nenhum documento encontrado"}
                </strong>
                <p>
                  {shelf === "favorites"
                    ? "Use a estrela no documento para guardá-lo aqui."
                    : shelf === "recent"
                      ? "Os documentos abertos aparecem aqui."
                      : "Escolha outro espaço, ajuste a busca ou crie um documento."}
                </p>
              </div>
            ))}
          {current && (
            <article key={current.id}>
              <div className="km-document-heading">
                <h3>{current.title}</h3>
                <button
                  type="button"
                  className="km-icon-button"
                  aria-label="Favoritar documento"
                  aria-pressed={favorites.includes(current.id)}
                  onClick={() => {
                    const next = favorites.includes(current.id)
                      ? favorites.filter((id) => id !== current.id)
                      : [current.id, ...favorites].slice(0, 40);
                    setFavorites(next);
                    saveShelf(shelfKey + ".favorites", next);
                  }}
                >
                  <Star size={17} aria-hidden="true" />
                </button>
              </div>
              <Publication
                key={current.id}
                token={token}
                page={current.id}
                revision={current.revision}
                replaced={replaced}
                onState={(value) => setPublished(value ? current.id : "")}
                onPublished={() => {
                  setPublications((count) => count + 1);
                  void attempt(() => browse());
                }}
                onChanged={() => attempt(() => open(current.id))}
              />
              {published === current.id && (
                <DocumentSituation
                  key={"situation-" + current.id}
                  token={token}
                  page={current.id}
                  title={current.title}
                  refresh={publications}
                  onStatus={setReplaced}
                />
              )}
              <div
                className="km-document-body"
                role="group"
                aria-label="Conteúdo do documento"
              >
                {current.blocks.length ? (
                  current.blocks.map((block) => (
                    <BlockView key={block.id} block={block} token={token} />
                  ))
                ) : (
                  <p>{current.content}</p>
                )}
              </div>
              <details>
                <summary>Editar documento</summary>
                <PlainForm
                  page={current}
                  save={async (change) => {
                    setError("");
                    try {
                      await call("/pages/" + current.id, "PATCH", {
                        ...change,
                        revision: current.revision,
                      });
                    } catch (error) {
                      const changed =
                        error instanceof Refusal && error.status === 409;
                      setError(
                        changed
                          ? "O documento mudou enquanto você escrevia. O seu texto continua no formulário. Confira e salve de novo."
                          : (error as Error).message,
                      );
                      if (changed)
                        await open(current.id).catch((error: Error) =>
                          setError(error.message),
                        );
                      return false;
                    }
                    attempt(async () => {
                      await browse();
                      await open(current.id);
                    });
                    return true;
                  }}
                />
              </details>
              <button
                onClick={() => {
                  if (
                    window.confirm(
                      "Mover este documento e seus descendentes para a lixeira?",
                    )
                  )
                    attempt(async () => {
                      await call("/pages/" + current.id, "DELETE");
                      setCurrent(undefined);
                      await browse();
                    });
                }}
              >
                Mover documento para a lixeira
              </button>
              {current.space_id && (
                <details>
                  <summary>Organizar na árvore</summary>
                  <form
                    onSubmit={(event) =>
                      submit(event, async (form) => {
                        await call("/pages/" + current.id + "/move", "POST", {
                          spaceId: current.space_id,
                          parentId: form.get("parent") || null,
                        });
                        await browse();
                        await open(current.id);
                      })
                    }
                  >
                    <label>
                      Documento pai
                      <select
                        name="parent"
                        defaultValue={current.parent_id ?? ""}
                      >
                        <option value="">Raiz do espaço</option>
                        {pages
                          .filter(
                            (item) =>
                              item.id !== current.id &&
                              item.space_id === current.space_id,
                          )
                          .map((item) => (
                            <option key={item.id} value={item.id}>
                              {item.title}
                            </option>
                          ))}
                      </select>
                    </label>
                    <button>Mover na árvore</button>
                  </form>
                </details>
              )}
              <details>
                <summary>Abrir editor colaborativo</summary>
                <CollaborationPanel
                  pageId={current.id}
                  spaceId={current.space_id}
                  token={token}
                  onSaved={(revision) => setSaved({ id: current.id, revision })}
                />
              </details>
              <details>
                <summary>Mover ou duplicar documento</summary>
                <form
                  onSubmit={(event) =>
                    submit(event, async (form) => {
                      const operation = String(form.get("operation"));
                      const parentId =
                        String(form.get("parentId") ?? "").trim() || null;
                      const result = await call<{ id: string }>(
                        "/pages/" + current.id + "/" + operation,
                        "POST",
                        { spaceId: form.get("destination"), parentId },
                      );
                      await browse();
                      await open(result.id);
                    })
                  }
                >
                  <label>
                    Operação{" "}
                    <select name="operation">
                      <option value="move">Mover</option>
                      <option value="duplicate">Duplicar</option>
                    </select>
                  </label>
                  <label>
                    Espaço de destino{" "}
                    <select
                      name="destination"
                      required
                      defaultValue={current.space_id ?? ""}
                    >
                      {spaces.map((item) => (
                        <option key={item.id} value={item.id}>
                          {item.title}
                        </option>
                      ))}
                    </select>
                  </label>
                  <label>
                    Dentro de qual documento{" "}
                    <select name="parentId">
                      <option value="">Nenhum, na raiz do espaço</option>
                      {pages
                        .filter((item) => item.id !== current.id)
                        .map((item) => (
                          <option key={item.id} value={item.id}>
                            {item.title}
                          </option>
                        ))}
                    </select>
                    <small>Escolha um documento do espaço de destino.</small>
                  </label>
                  <button>Aplicar alteração</button>
                </form>
              </details>
              <div
                className="km-document-tools"
                aria-label="Detalhes do documento"
              >
                {(["Comentários", "Anexos", "Relações"] as const).map(
                  (name) => (
                    <button
                      key={name}
                      type="button"
                      aria-haspopup="dialog"
                      onClick={() => setDrawer(name)}
                    >
                      {name}
                    </button>
                  ),
                )}
              </div>
              {drawer && (
                <ActionDrawer
                  title={drawer}
                  onClose={() => setDrawer(undefined)}
                >
                  {error && <p role="alert">{error}</p>}
                  {drawer === "Comentários" && (
                    <>
                      <ul>
                        {comments.map((comment) => (
                          <li key={comment.id}>
                            <span>
                              {comment.deleted
                                ? "Comentário excluído"
                                : comment.body}
                            </span>
                            {comment.resolved ? " · Resolvido" : ""}
                            {comment.orphaned
                              ? " · Bloco removido"
                              : comment.anchor
                                ? " · Comentário no bloco"
                                : ""}
                            {comment.editable && !comment.root_id && (
                              <button
                                onClick={() =>
                                  attempt(async () => {
                                    await call(
                                      "/pages/" +
                                        current.id +
                                        "/comments/" +
                                        comment.id,
                                      "PATCH",
                                      { resolved: !comment.resolved },
                                    );
                                    await open(current.id);
                                  })
                                }
                              >
                                {comment.resolved
                                  ? "Reabrir comentário"
                                  : "Resolver comentário"}
                              </button>
                            )}
                            {comment.editable && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (
                                    window.confirm(
                                      "Excluir este comentário de vez? As respostas de outras pessoas continuam.",
                                    )
                                  )
                                    attempt(async () => {
                                      await call(
                                        "/pages/" +
                                          current.id +
                                          "/comments/" +
                                          comment.id,
                                        "DELETE",
                                      );
                                      await open(current.id);
                                    });
                                }}
                              >
                                Excluir comentário
                              </button>
                            )}
                            {comment.history.length > 0 && (
                              <details>
                                <summary>Histórico do comentário</summary>
                                <ul>
                                  {comment.history.map((entry, index) => (
                                    <li key={entry.at + index}>
                                      {entry.body} ·{" "}
                                      {entry.resolved ? "Resolvido" : "Aberto"}
                                    </li>
                                  ))}
                                </ul>
                              </details>
                            )}
                          </li>
                        ))}
                      </ul>
                      <form
                        onSubmit={(event) =>
                          submit(event, async (form) => {
                            await call(
                              "/pages/" + current.id + "/comments",
                              "POST",
                              {
                                text: form.get("text"),
                                ...(form.get("anchor")
                                  ? { anchor: form.get("anchor") }
                                  : {}),
                              },
                            );
                            await open(current.id);
                          })
                        }
                      >
                        <label>
                          Novo comentário{" "}
                          <input name="text" required maxLength={4000} />
                        </label>
                        {!!current.blocks.length && (
                          <label>
                            Bloco do comentário{" "}
                            <select name="anchor">
                              <option value="">Comentário geral</option>
                              {current.blocks.map((block) => (
                                <option key={block.id} value={block.id}>
                                  {block.text.slice(0, 120) || "Bloco vazio"}
                                </option>
                              ))}
                            </select>
                          </label>
                        )}
                        <button>Comentar</button>
                      </form>
                    </>
                  )}
                  {drawer === "Anexos" && (
                    <>
                      <ul>
                        {attachments.map((file) => (
                          <li key={file.id}>
                            {file.filename} ·{" "}
                            {file.scan_state === "pending"
                              ? "Em quarentena"
                              : file.scan_state === "clean"
                                ? "Verificado"
                                : "Rejeitado"}
                            {file.scan_state === "clean" &&
                              file.content_type.startsWith("text/") && (
                                <button
                                  onClick={() =>
                                    attempt(async () => {
                                      const fileData = await call<{
                                        data: string;
                                      }>(
                                        "/pages/" +
                                          current.id +
                                          "/attachments/" +
                                          file.id,
                                      );
                                      setPreview(
                                        new TextDecoder().decode(
                                          Uint8Array.from(
                                            atob(fileData.data),
                                            (char) => char.charCodeAt(0),
                                          ),
                                        ),
                                      );
                                    })
                                  }
                                >
                                  Prévia de texto
                                </button>
                              )}
                            {file.scan_state === "clean" && (
                              <button
                                onClick={() =>
                                  attempt(async () => {
                                    const result = await call<{
                                      filename: string;
                                      data: string;
                                    }>(
                                      "/pages/" +
                                        current.id +
                                        "/attachments/" +
                                        file.id,
                                    );
                                    const bytes = Uint8Array.from(
                                      atob(result.data),
                                      (char) => char.charCodeAt(0),
                                    );
                                    const url = URL.createObjectURL(
                                      new Blob([bytes], {
                                        type: "application/octet-stream",
                                      }),
                                    );
                                    const link = document.createElement("a");
                                    link.href = url;
                                    link.download = result.filename;
                                    link.click();
                                    setTimeout(
                                      () => URL.revokeObjectURL(url),
                                      1000,
                                    );
                                  })
                                }
                              >
                                Baixar
                              </button>
                            )}
                            {pageAccess === "allowed" && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (
                                    window.confirm(
                                      `Excluir o anexo “${file.filename}” de vez? Imagens do documento que usam este arquivo deixam de aparecer.`,
                                    )
                                  )
                                    attempt(async () => {
                                      await call(
                                        "/pages/" +
                                          current.id +
                                          "/attachments/" +
                                          file.id,
                                        "DELETE",
                                      );
                                      setPreview(undefined);
                                      await open(current.id);
                                    });
                                }}
                              >
                                Excluir anexo
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                      <form
                        onSubmit={(event) =>
                          submit(event, async (form) => {
                            const files = form.getAll("files");
                            for (const file of files) {
                              if (
                                typeof file === "string" ||
                                file.size === 0 ||
                                file.size > 8 * 1024 * 1024
                              )
                                throw new Error(
                                  "Selecione arquivos de até 8 MiB cada.",
                                );
                              const bytes = new Uint8Array(
                                await file.arrayBuffer(),
                              );
                              const segments = [];
                              for (let i = 0; i < bytes.length; i += 8192)
                                segments.push(
                                  String.fromCharCode(
                                    ...bytes.subarray(i, i + 8192),
                                  ),
                                );
                              const checksum = Array.from(
                                new Uint8Array(
                                  await crypto.subtle.digest("SHA-256", bytes),
                                ),
                                (byte) => byte.toString(16).padStart(2, "0"),
                              ).join("");
                              const path = "/pages/" + current.id + "/uploads";
                              const upload = await call<{ id: string }>(
                                path,
                                "POST",
                                {
                                  filename: file.name,
                                  mediaType: file.type,
                                  size: bytes.length,
                                  checksum,
                                },
                              );
                              const result = await call<{ scanState: string }>(
                                path + "/" + upload.id,
                                "PUT",
                                { data: btoa(segments.join("")) },
                              );
                              if (result.scanState === "rejected")
                                throw new Error(
                                  "Anexo rejeitado pelo scanner.",
                                );
                            }
                            await open(current.id);
                          })
                        }
                      >
                        <label>
                          Arquivos{" "}
                          <input name="files" type="file" multiple required />
                        </label>
                        <button>Enviar anexos</button>
                      </form>
                      {preview !== undefined && (
                        <section aria-label="Prévia do anexo">
                          <button onClick={() => setPreview(undefined)}>
                            Fechar prévia
                          </button>
                          <pre>{preview}</pre>
                        </section>
                      )}
                    </>
                  )}
                  {drawer === "Relações" && (
                    <>
                      <ul>
                        {relations.map((relation) => (
                          <li key={relation.id}>
                            {relation.broken ? (
                              "Link indisponível"
                            ) : (
                              <button
                                onClick={() =>
                                  attempt(() =>
                                    open(
                                      relation.source_id === current.id
                                        ? relation.target_id
                                        : relation.source_id,
                                    ),
                                  )
                                }
                              >
                                {relationNames[relation.kind] ?? relation.kind}
                              </button>
                            )}
                            {pageAccess === "allowed" && (
                              <button
                                type="button"
                                onClick={() => {
                                  if (
                                    window.confirm(
                                      "Excluir esta relação? Os dois documentos continuam.",
                                    )
                                  )
                                    attempt(async () => {
                                      await call(
                                        "/pages/" +
                                          current.id +
                                          "/relations/" +
                                          relation.id,
                                        "DELETE",
                                      );
                                      await open(current.id);
                                    });
                                }}
                              >
                                Excluir relação
                              </button>
                            )}
                          </li>
                        ))}
                      </ul>
                      <form
                        onSubmit={(event) =>
                          submit(event, async (form) => {
                            await call(
                              "/pages/" + current.id + "/relations",
                              "POST",
                              {
                                targetId: form.get("targetId"),
                                type: form.get("type"),
                              },
                            );
                            await open(current.id);
                          })
                        }
                      >
                        <label>
                          Documento relacionado{" "}
                          <select name="targetId" required>
                            <option value="">Selecionar</option>
                            {pages
                              .filter((item) => item.id !== current.id)
                              .map((item) => (
                                <option key={item.id} value={item.id}>
                                  {item.title}
                                </option>
                              ))}
                          </select>
                        </label>
                        <label>
                          Tipo de relação{" "}
                          <select name="type">
                            <option value="reference">Referência</option>
                            <option value="dependency">Dependência</option>
                            <option value="complement">Complemento</option>
                          </select>
                        </label>
                        <button>Adicionar relação</button>
                      </form>
                    </>
                  )}
                </ActionDrawer>
              )}
            </article>
          )}
          {transferOpen && (space || current) && (
            <ActionDrawer
              title="Importação e exportação"
              onClose={() => setTransferOpen(false)}
            >
              <WikiTransfer
                call={call}
                spaceId={space}
                pageId={current?.id}
                refresh={() => browse()}
              />
            </ActionDrawer>
          )}
        </div>
      </div>
    </section>
  );
}
