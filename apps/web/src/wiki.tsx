import "./wiki-layout.css";
import { CollaborativeEditor } from "./collaborative-editor";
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
};
type Page = Summary & {
  content: string;
  revision: number;
  tags: string[];
  blocks: { id: string; text: string }[];
};
type Comment = {
  id: string;
  body: string;
  resolved: boolean;
  anchor: string | null;
  orphaned: boolean;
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

function useWikiEditPermission(token: string, scope: string) {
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
        action: "content.edit",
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
  }, [scope, token]);

  return result?.token === token && result.scope === scope
    ? result.access
    : "loading";
}

export function Wiki({
  token,
  onPermissions,
}: {
  token: string;
  onPermissions?: () => void;
}) {
  const [spaces, setSpaces] = useState<Space[]>([]);
  const [pages, setPages] = useState<Summary[]>([]);
  const [current, setCurrent] = useState<Page>();
  const [comments, setComments] = useState<Comment[]>([]);
  const [attachments, setAttachments] = useState<Attachment[]>([]);
  const [relations, setRelations] = useState<Relation[]>([]);
  const [space, setSpace] = useState("");
  const spaceAccess = useWikiEditPermission(token, "organization");
  const documentAccess = useWikiEditPermission(token, space);
  const [notice, setNotice] = useState("");
  const [query, setQuery] = useState("");
  const [error, setError] = useState("");
  const [trash, setTrash] = useState<
    { id: string; kind: string; deleted_at: string }[]
  >([]);
  const [showTrash, setShowTrash] = useState(false);
  const [preview, setPreview] = useState<string>();
  const dragged = useRef<string | null>(null);

  async function call<T>(
    path: string,
    method = "GET",
    body?: unknown,
  ): Promise<T> {
    const response = await fetch("/v1/wiki" + path, {
      method,
      headers: {
        Authorization: "Bearer " + token,
        "Content-Type": "application/json",
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(7000),
    });
    if (!response.ok)
      throw new Error(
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
    setCurrent(undefined);
    setPreview(undefined);
    setComments([]);
    setAttachments([]);
    setRelations([]);
    const base = "/pages/" + id;
    const [page, comments, attachments, relations] = await Promise.all([
      call<Page>(base),
      call<Comment[]>(base + "/comments"),
      call<Attachment[]>(base + "/attachments"),
      call<Relation[]>(base + "/relations"),
    ]);
    setCurrent(page);
    setComments(comments);
    setAttachments(attachments);
    setRelations(relations);
  }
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
                {page.title}
              </button>
              {page.snippet && <p>{page.snippet}</p>}
              {tree(page.id)}
            </li>
          ))}
      </ul>
    ) : null;
  }

  return (
    <section className="km-wiki" aria-labelledby="wiki-title">
      <h2 id="wiki-title">Wiki</h2>
      {error && <p role="alert">{error}</p>}
      {notice && <p role="status">{notice}</p>}
      <div className="km-wiki-layout">
        <aside className="km-wiki-tree" aria-label="Espaços e documentos">
          <form onSubmit={(event) => submit(event, async () => browse())}>
            <label>
              Espaço{" "}
              <select
                aria-label="Espaço"
                value={space}
                onChange={(event) => {
                  setSpace(event.target.value);
                  attempt(() => browse(event.target.value));
                }}
              >
                <option value="">Todos os espaços</option>
                {spaces.map((space) => (
                  <option key={space.id} value={space.id}>
                    {space.title}
                  </option>
                ))}
              </select>
            </label>
            <label>
              Buscar documentos{" "}
              <input
                id="km-wiki-search"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
              />
            </label>
            <button>Buscar</button>
          </form>
          {pages.length ? tree(null) : <p>Nenhum documento encontrado.</p>}
        </aside>
        <div className="km-wiki-document">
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
                    {item.kind === "space" ? "Espaço" : "Documento"} · {item.id}
                    <button
                      onClick={() =>
                        attempt(async () => {
                          await call("/trash/" + item.id + "/restore", "POST", {
                            kind: item.kind,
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
          {spaceAccess === "allowed" && (
            <details className="km-wiki-create">
              <summary>Criar espaço</summary>
              <form
                onSubmit={(event) => {
                  const disclosure = event.currentTarget.closest("details");
                  submit(event, async (form) => {
                    const created = await call<{ id: string }>(
                      "/spaces",
                      "POST",
                      { title: form.get("title") },
                    );
                    if (disclosure) disclosure.open = false;
                    setNotice("Espaço criado.");
                    setSpaces(await call<Space[]>("/spaces"));
                    setSpace(created.id);
                    await browse(created.id);
                  });
                }}
              >
                <label>
                  Nome do espaço <input name="title" required maxLength={160} />
                </label>
                <button>Criar espaço</button>
              </form>
            </details>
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
          {!current && (
            <p>Abra um documento na árvore ou crie um no espaço selecionado.</p>
          )}
          {current && (
            <article key={current.id}>
              <h3>{current.title}</h3>
              <p style={{ whiteSpace: "pre-wrap" }}>{current.content}</p>
              <details>
                <summary>Editar documento</summary>
                <form
                  onSubmit={(event) =>
                    submit(event, async (form) => {
                      await call("/pages/" + current.id, "PATCH", {
                        title: form.get("title"),
                        content: form.get("content"),
                        revision: current.revision,
                        tags: String(form.get("tags"))
                          .split(",")
                          .map((tag) => tag.trim())
                          .filter(Boolean),
                      });
                      await browse();
                      await open(current.id);
                    })
                  }
                >
                  <label>
                    Título{" "}
                    <input name="title" defaultValue={current.title} required />
                  </label>
                  <label>
                    Conteúdo{" "}
                    <textarea name="content" defaultValue={current.content} />
                  </label>
                  <label>
                    Tags{" "}
                    <input name="tags" defaultValue={current.tags.join(", ")} />
                  </label>
                  <button>Salvar documento</button>
                </form>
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
                />
              </details>
              <h4>Comentários</h4>
              <ul>
                {comments.map((comment) => (
                  <li key={comment.id}>
                    <span>{comment.body}</span>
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
                    await call("/pages/" + current.id + "/comments", "POST", {
                      text: form.get("text"),
                      ...(form.get("anchor")
                        ? { anchor: form.get("anchor") }
                        : {}),
                    });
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
                    ID do documento pai <input name="parentId" />
                  </label>
                  <button>Aplicar alteração</button>
                </form>
              </details>
              <h4>Anexos</h4>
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
                              const fileData = await call<{ data: string }>(
                                "/pages/" +
                                  current.id +
                                  "/attachments/" +
                                  file.id,
                              );
                              setPreview(
                                new TextDecoder().decode(
                                  Uint8Array.from(atob(fileData.data), (char) =>
                                    char.charCodeAt(0),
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
                            setTimeout(() => URL.revokeObjectURL(url), 1000);
                          })
                        }
                      >
                        Baixar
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
                      const bytes = new Uint8Array(await file.arrayBuffer());
                      const segments = [];
                      for (let i = 0; i < bytes.length; i += 8192)
                        segments.push(
                          String.fromCharCode(...bytes.subarray(i, i + 8192)),
                        );
                      const checksum = Array.from(
                        new Uint8Array(
                          await crypto.subtle.digest("SHA-256", bytes),
                        ),
                        (byte) => byte.toString(16).padStart(2, "0"),
                      ).join("");
                      const path = "/pages/" + current.id + "/uploads";
                      const upload = await call<{ id: string }>(path, "POST", {
                        filename: file.name,
                        mediaType: file.type,
                        size: bytes.length,
                        checksum,
                      });
                      const result = await call<{ scanState: string }>(
                        path + "/" + upload.id,
                        "PUT",
                        { data: btoa(segments.join("")) },
                      );
                      if (result.scanState === "rejected")
                        throw new Error("Anexo rejeitado pelo scanner.");
                    }
                    await open(current.id);
                  })
                }
              >
                <label>
                  Arquivos <input name="files" type="file" multiple required />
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
              <h4>Relações</h4>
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
                        {relation.kind}
                      </button>
                    )}
                  </li>
                ))}
              </ul>
              <form
                onSubmit={(event) =>
                  submit(event, async (form) => {
                    await call("/pages/" + current.id + "/relations", "POST", {
                      targetId: form.get("targetId"),
                      type: form.get("type"),
                    });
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
                    <option value="replacement">Substituição</option>
                  </select>
                </label>
                <button>Adicionar relação</button>
              </form>
            </article>
          )}
          {(space || current) && (
            <WikiTransfer
              call={call}
              spaceId={space}
              pageId={current?.id}
              refresh={() => browse()}
            />
          )}
        </div>
      </div>
    </section>
  );
}
