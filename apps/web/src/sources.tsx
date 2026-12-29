import { plannedSources } from "./options";
import {
  BookOpen,
  Cloud,
  Download,
  ExternalLink,
  FileUp,
  GitBranch,
  Plug,
  RefreshCw,
  Trash2,
} from "lucide-react";
import {
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
  type FormEvent,
} from "react";
import { ActionDrawer } from "./action-drawer";
import { DocumentHistory } from "./document-history";
import { ActionButton } from "./module-experience";
import { sourceStates } from "./source-states";
import { request } from "./step-up";
import {
  FileProgress,
  partly,
  percent,
  size as fileSize,
  type Stage,
} from "./file-progress";
import {
  cancelUpload,
  discardUpload,
  interruptedUploads,
  sendFiles,
  useUploads,
  type Interrupted,
} from "./uploads";
import { downloadFile } from "./wiki-transfer";

type Space = {
  id: string;
  title: string;
  approval: boolean;
  upload: boolean;
  connect: boolean;
};
type Source = {
  id: string;
  provider: string;
  title: string;
  space: { id: string; title: string };
  folder: string | null;
  hasCredential: boolean;
  state: string;
  problem: string | null;
  syncedAt: string | null;
  skipped: number;
  files: number;
  ready: number;
  processing: number;
  failed: number;
  retryable: number;
  manage: boolean;
};
type Overview = { spaces: Space[]; sources: Source[]; providers: string[] };
type SourceDocument = {
  key: string;
  id: string | null;
  title: string;
  state: string;
  error: string | null;
  url: string | null;
  earlier: boolean;
  unreadPages: number;
  size: number | null;
  stages: Stage[];
};
type Original = {
  filename: string;
  data: string;
  version: string;
  next: number | null;
};

class RequestError extends Error {
  constructor(readonly status: number) {
    super("Request failed");
  }
}

async function send<T>(
  token: string,
  path: string,
  method = "GET",
  body?: Record<string, unknown>,
) {
  const response = await request("/v1" + path, {
    method,
    headers: {
      Authorization: "Bearer " + token,
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  if (!response.ok) throw new RequestError(response.status);
  return (await response.json()) as T;
}

export async function openOriginal(
  token: string,
  page: string,
  version?: string | null,
) {
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let chosen = version ?? "";
  // A large file comes in parts, all of them from the same version.
  for (let at = 0; ;) {
    const file = await send<Original>(
      token,
      `/sources/documents/${page}/file?${new URLSearchParams({
        at: String(at),
        ...(chosen ? { version: chosen } : {}),
      })}`,
    );
    parts.push(Uint8Array.from(atob(file.data), (char) => char.charCodeAt(0)));
    if (file.next === null) return downloadFile(file.filename, ...parts);
    at = file.next;
    chosen = file.version;
  }
}

export const providerNames: Record<string, string> = {
  upload: "Arquivo enviado",
  github: "GitHub",
  gcs: "Bucket do Google Cloud",
  drive: "Google Drive",
};

const accepted =
  ".pdf,.docx,.xlsx,.pptx,.txt,.md,.markdown,.csv,.vtt,.srt,.rst,.adoc";

const documentStates: Record<string, string> = {
  ready: "Disponível",
  processing: "Processando",
  error: "Com erro",
  blocked: "Bloqueado",
};

// What happened to a source and what the person can do about it.
const sourceHelp: Record<string, string> = {
  not_found:
    "A origem não foi encontrada ou a chave não permite ler. Confira o nome e, se for privada, troque a chave. O conteúdo fica fora das respostas até o acesso voltar.",
  key_rejected:
    "A chave foi recusada: pode ter vencido ou sido cancelada. Troque a chave. O conteúdo fica fora das respostas até lá.",
  api_disabled:
    "A Google Drive API está desligada no projeto da chave. No Google Cloud, abra “APIs e serviços”, ative a Google Drive API e use “Atualizar agora”.",
  moved:
    "A origem mudou de endereço. Desconecte e conecte de novo com o endereço atual.",
  replaced:
    "Há outra origem com o mesmo nome no lugar da que foi conectada. Desconecte e conecte de novo se for a correta.",
  owner_left:
    "Quem conectou esta fonte saiu da organização, e a leitura parou. O conteúdo sai das respostas depois de 24 horas sem conferir a origem. Use “Atualizar agora” para assumir a conexão.",
  owner_access:
    "Quem conectou esta fonte perdeu a permissão neste espaço, e a leitura parou. O conteúdo sai das respostas depois de 24 horas sem conferir a origem. Use “Atualizar agora” para assumir a conexão.",
  approval_required:
    "Este espaço passou a exigir aprovação, e a leitura parou. O que já foi lido continua disponível.",
  branch_missing:
    "A ramificação informada não existe mais. Desconecte e conecte de novo com a ramificação correta. O conteúdo fica fora das respostas até lá.",
  too_many_files:
    "A origem tem mais de 500 arquivos de texto. Desconecte e conecte de novo indicando uma pasta. O conteúdo fica fora das respostas até lá.",
  nothing_found:
    "Nenhum arquivo de um tipo aceito foi encontrado. Confira a pasta e os tipos aceitos.",
  rate_limited:
    "A origem pediu para esperar. A leitura continua sozinha em alguns minutos.",
  unavailable:
    "A origem não respondeu. Uma nova tentativa é feita sozinha em alguns minutos.",
};
const documentHelp: Record<string, string> = {
  infected:
    "O antivírus encontrou uma ameaça. O arquivo não foi guardado. Envie uma versão limpa.",
  no_text:
    "O arquivo não tem texto que possa ser lido, como em páginas digitalizadas. Envie uma versão com texto.",
  not_allowed:
    "O espaço passou a exigir aprovação, ou quem enviou não pode mais publicar nele. Escolha outro espaço ou peça a quem pode publicar para enviar de novo.",
  encrypted: "O arquivo tem senha. Remova a senha e envie de novo.",
  too_large:
    "Uma parte do arquivo é complexa demais para ser lida, como uma planilha com textos enormes. Divida em partes menores.",
  unverified:
    "O antivírus não conseguiu examinar o arquivo por inteiro, e ele não foi guardado. Salve de novo sem arquivos embutidos ou divida em partes.",
  unreadable:
    "O arquivo está danificado ou não corresponde ao tipo. Abra, salve de novo e envie outra vez.",
  storage_full:
    "O espaço de armazenamento da organização acabou. Exclua arquivos ou fale com o administrador.",
  empty: "O arquivo está vazio.",
  scanner_wait: "Aguardando o antivírus. Continua sozinho.",
};
const otherProblem = "Não foi possível processar. Tente de novo.";

function sourceAdvice(source: Source) {
  if (source.state === "disabled")
    return "A leitura desta origem está desligada para a sua empresa. O conteúdo não foi apagado. Quem administra a plataforma pode ligá-la.";
  if (source.state === "checking")
    return "O conteúdo volta a aparecer assim que a origem confirmar o acesso.";
  if (source.problem) return sourceHelp[source.problem] ?? otherProblem;
  if (source.failed)
    return `${source.failed === 1 ? "1 arquivo precisa" : source.failed + " arquivos precisam"} de atenção. Abra os arquivos para ver o que fazer.`;
  if (source.provider !== "upload" && !source.syncedAt)
    return "A primeira leitura já começou.";
  return "";
}

function SpaceField({
  spaces,
  value,
  onChange,
}: {
  spaces: Space[];
  value: string;
  onChange: (id: string) => void;
}) {
  return (
    <label>
      Espaço
      <select
        required
        value={value}
        onChange={(event) => onChange(event.currentTarget.value)}
      >
        {spaces.map((space) => (
          <option key={space.id} value={space.id}>
            {space.title}
          </option>
        ))}
      </select>
      <small>Quem pode ler este espaço poderá ver o conteúdo.</small>
    </label>
  );
}

function CreateSpace({
  token,
  onCreated,
}: {
  token: string;
  onCreated: () => Promise<void>;
}) {
  const [problem, setProblem] = useState("");
  return (
    <form
      className="km-source-form"
      onSubmit={(event) => {
        event.preventDefault();
        const title = String(new FormData(event.currentTarget).get("title"));
        setProblem("");
        void send(token, "/wiki/spaces", "POST", { title }).then(
          onCreated,
          () =>
            setProblem(
              "Você ainda não pode publicar em nenhum espaço. Peça acesso ao administrador.",
            ),
        );
      }}
    >
      <p>
        O conhecimento fica em um espaço, que define quem pode ler. Crie o
        primeiro ou peça acesso a um que já exista.
      </p>
      <label>
        Nome do espaço
        <input name="title" required maxLength={160} />
      </label>
      {problem && <p role="alert">{problem}</p>}
      <ActionButton kind="primary" type="submit">
        Criar espaço
      </ActionButton>
    </form>
  );
}

// Files on their way. Without keys, shows everything that still needs attention.
function UploadList({ keys }: { keys?: string[] }) {
  const uploads = useUploads().filter(({ key, state }) =>
    keys ? keys.includes(key) && state !== "failed" : state !== "done",
  );
  if (!uploads.length) return null;
  return (
    <ul className="km-source-files" aria-label="Envios">
      {uploads.map(({ key, name, size, sent, state, problem }) => (
        <li key={key}>
          <div>
            <strong>{name}</strong>
            <p>
              {state === "done"
                ? "Recebido: " + fileSize(size)
                : state === "waiting"
                  ? "Na fila, " + fileSize(size)
                  : state === "failed"
                    ? "Não enviado: " + problem
                    : `${state === "retrying" ? "Conexão interrompida, tentando de novo" : "Enviando"}: ${percent(sent, size)}% de ${fileSize(size)}`}
            </p>
            {["sending", "retrying"].includes(state) && (
              <progress
                max={size}
                value={sent}
                aria-label={"Envio de " + name}
              />
            )}
          </div>
          {state !== "done" && (
            <ActionButton
              aria-label={
                (state === "failed" ? "Dispensar " : "Cancelar envio de ") +
                name
              }
              onClick={() => void cancelUpload(key)}
            >
              {state === "failed" ? "Dispensar" : "Cancelar"}
            </ActionButton>
          )}
        </li>
      ))}
    </ul>
  );
}

function InterruptedList({
  token,
  changed,
}: {
  token: string;
  changed: number;
}) {
  const [files, setFiles] = useState<Interrupted[]>([]);
  const load = useCallback(
    () =>
      interruptedUploads(token).then(setFiles, () => {
        // The list is only a reminder. The rest of the screen says what failed.
      }),
    [token],
  );
  useEffect(() => void load(), [load, changed]);
  if (!files.length) return null;
  return (
    <section aria-label="Envios interrompidos">
      <p>
        Estes envios pararam no meio. Escolha o mesmo arquivo em “Adicionar
        conhecimento” para continuar de onde parou. Depois de 24 horas, eles são
        descartados.
      </p>
      <ul className="km-source-files">
        {files.map(({ id, space, name, size, received }) => (
          <li key={id}>
            <div>
              <strong>{name}</strong>
              <p>
                Espaço {space}, {percent(received, size)}% de {fileSize(size)}{" "}
                recebidos
              </p>
            </div>
            <ActionButton
              aria-label={"Descartar " + name}
              onClick={() => void discardUpload(id).then(load, load)}
            >
              Descartar
            </ActionButton>
          </li>
        ))}
      </ul>
    </section>
  );
}

function SendFiles({
  spaces,
  onSent,
}: {
  spaces: Space[];
  onSent: () => Promise<void>;
}) {
  const [space, setSpace] = useState(spaces[0]?.id ?? "");
  const [batch, setBatch] = useState<string[]>([]);
  const [refused, setRefused] = useState<string[]>([]);
  const uploads = useUploads().filter(({ key }) => batch.includes(key));
  const failed = uploads.filter(({ state }) => state === "failed");
  const received = uploads.filter(({ state }) => state === "done").length;
  const busy = received + failed.length < uploads.length;
  const problems = [
    ...refused,
    ...failed.map(({ name, problem }) => name + ": " + problem),
  ];
  useEffect(() => {
    if (received) void onSent();
  }, [received, onSent]);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const files = new FormData(form)
      .getAll("files")
      .filter((file): file is File => file instanceof File && !!file.name);
    const wrong: string[] = [];
    const good = files.filter((file) => {
      const extension = "." + (file.name.split(".").at(-1) ?? "").toLowerCase();
      const early = !accepted.split(",").includes(extension)
        ? "este tipo de arquivo não é aceito"
        : !file.size
          ? "está vazio"
          : "";
      if (early) wrong.push(file.name + ": " + early);
      return !early;
    });
    setRefused(wrong);
    setBatch(sendFiles(space, good));
    form.reset();
  }
  return (
    <form
      className="km-source-form"
      onSubmit={submit}
      aria-label="Enviar arquivos"
    >
      <label>
        Arquivos
        <input type="file" name="files" multiple required accept={accepted} />
        <small>
          PDF, Word, Excel, PowerPoint, texto, Markdown, CSV ou transcrição (VTT
          e SRT), de qualquer tamanho. Arquivos grandes são divididos e
          preparados em segundo plano. Um arquivo com o mesmo nome vira a versão
          nova.
        </small>
      </label>
      <SpaceField spaces={spaces} value={space} onChange={setSpace} />
      <ActionButton kind="primary" type="submit">
        Enviar
      </ActionButton>
      <UploadList keys={batch} />
      {!!uploads.length && (busy || received > 0) && (
        <p role="status">
          {busy
            ? "Enviando. Você pode fechar este painel e usar o sistema, mas mantenha esta página aberta."
            : received === 1
              ? "Arquivo recebido. Acompanhe em “Ver arquivos” quando ele entra na base."
              : received +
                " arquivos recebidos. Acompanhe em “Ver arquivos” quando eles entram na base."}
        </p>
      )}
      {!!problems.length && (
        <div role="alert">
          <p>Não enviados:</p>
          <ul>
            {problems.map((problem) => (
              <li key={problem}>{problem}</li>
            ))}
          </ul>
        </div>
      )}
    </form>
  );
}

function KeyField({
  provider,
  required,
}: {
  provider: string;
  required?: boolean;
}) {
  return provider === "github" ? (
    <label>
      Chave de acesso{required ? "" : " (só para repositório privado)"}
      <input
        name="credential"
        type="password"
        autoComplete="off"
        required={required}
      />
      <small>
        No GitHub, crie uma chave do tipo “fine-grained” só para este
        repositório, com a permissão Contents em “Read-only”. Ela fica guardada
        cifrada e não é mostrada de novo.
      </small>
    </label>
  ) : (
    <label>
      Chave da conta de serviço (JSON)
      {required || provider === "drive" ? "" : ", se o bucket não for público"}
      <textarea
        name="credential"
        rows={4}
        autoComplete="off"
        spellCheck={false}
        required={required || provider === "drive"}
      />
      <small>
        {provider === "drive"
          ? "No Google Cloud, ative a Google Drive API e crie uma conta de serviço, sem nenhum papel. No Drive, compartilhe só esta pasta com o e-mail dela, como “Leitor”. Cole aqui o conteúdo do arquivo JSON."
          : "No Google Cloud, use uma conta de serviço com o papel “Leitor de objetos do Storage” só neste bucket e cole o conteúdo do arquivo JSON."}{" "}
        Ele fica guardado cifrado e não é mostrado de novo.
      </small>
    </label>
  );
}

function Connect({
  token,
  spaces,
  providers,
  onConnected,
}: {
  token: string;
  spaces: Space[];
  providers: string[];
  onConnected: () => Promise<void>;
}) {
  const [provider, setProvider] = useState(providers[0] ?? "");
  const [space, setSpace] = useState(spaces[0]?.id ?? "");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const [problem, setProblem] = useState("");
  if (!providers.length)
    return (
      <p>
        A leitura de fontes externas está desligada para a sua organização. Quem
        instalou o sistema pode ligá-la. Enquanto isso, você pode enviar
        arquivos.
      </p>
    );
  if (!spaces.length)
    return (
      <p>
        Para conectar uma fonte você precisa administrar um espaço. Peça ao
        administrador da organização.
      </p>
    );
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const fields = Object.fromEntries(new FormData(form));
    const failed = (error: unknown) => {
      const status = error instanceof RequestError ? error.status : 0;
      setProblem(
        status === 400
          ? "Confira o endereço e a chave. Um deles não está no formato esperado."
          : status === 409
            ? "Esta fonte já está conectada a este espaço."
            : "Não foi possível conectar. Tente de novo.",
      );
    };
    setBusy(true);
    setMessage("");
    setProblem("");
    void (async () => {
      try {
        await send(token, "/sources", "POST", {
          ...fields,
          provider,
          spaceId: space,
        });
      } catch (error) {
        failed(error);
        return;
      }
      form.reset();
      setMessage("Fonte conectada. A primeira leitura já começou.");
      await onConnected();
    })()
      .catch(failed)
      .finally(() => setBusy(false));
  }
  return (
    <>
      <form
        className="km-source-form"
        onSubmit={submit}
        aria-label="Conectar uma fonte"
      >
        <fieldset>
          <legend>De onde vem o conteúdo</legend>
          {providers.map((name) => (
            <label key={name} className="km-source-choice">
              <input
                type="radio"
                name="kind"
                checked={provider === name}
                onChange={() => setProvider(name)}
              />
              {providerNames[name]}
            </label>
          ))}
          <details>
            <summary>Ainda não disponíveis</summary>
            {plannedSources.map((name) => (
              <label key={name} className="km-source-choice">
                <input type="radio" name="kind" disabled />
                {name}
              </label>
            ))}
          </details>
        </fieldset>
        {provider === "github" ? (
          <>
            <label>
              Repositório
              <input
                name="target"
                required
                placeholder="organizacao/repositorio"
              />
            </label>
            <label>
              Ramificação (opcional)
              <input name="branch" />
              <small>Sem preencher, usa a principal.</small>
            </label>
          </>
        ) : provider === "drive" ? (
          <label>
            Endereço da pasta
            <input
              name="target"
              required
              placeholder="https://drive.google.com/drive/folders/…"
            />
            <small>
              Lê os arquivos desta pasta e das que estão dentro dela, até 500.
              Para reuniões do Google Meet, use a pasta onde ele guarda as
              transcrições.
            </small>
          </label>
        ) : (
          <label>
            Nome do bucket
            <input name="target" required placeholder="nome-do-bucket" />
          </label>
        )}
        {provider !== "drive" && (
          <label>
            Pasta (opcional)
            <input name="folder" placeholder="docs" />
            <small>Lê só os arquivos desta pasta, até 500.</small>
          </label>
        )}
        <KeyField key={provider} provider={provider} />
        <SpaceField spaces={spaces} value={space} onChange={setSpace} />
        <p>
          O sistema só lê. Ele confere mudanças a cada 15 minutos, e nada é
          alterado na origem.
        </p>
        <ActionButton kind="primary" type="submit" disabled={busy}>
          {busy ? "Conectando…" : "Conectar"}
        </ActionButton>
      </form>
      {message && <p role="status">{message}</p>}
      {problem && <p role="alert">{problem}</p>}
    </>
  );
}

function SourceFiles({
  token,
  source,
  onChanged,
}: {
  token: string;
  source: Source;
  onChanged: () => Promise<void>;
}) {
  const [documents, setDocuments] = useState<SourceDocument[]>();
  const [problem, setProblem] = useState("");
  const [removing, setRemoving] = useState("");
  // The counts change when the worker finishes a file.
  const stamp = [source.ready, source.processing, source.failed].join("-");
  const load = useCallback(
    () =>
      send<{ documents: SourceDocument[] }>(
        token,
        `/sources/${source.id}/documents`,
      ).then(
        (result) => setDocuments(result.documents),
        () => setProblem("Não foi possível carregar os arquivos."),
      ),
    [token, source.id],
  );
  useEffect(() => void load(), [load, stamp]);
  const preparing = documents?.some(({ state }) => state === "processing");
  useEffect(() => {
    if (!preparing) return;
    const timer = setInterval(() => void load(), 3000);
    return () => clearInterval(timer);
  }, [load, preparing]);
  async function act(operation: () => Promise<unknown>, failure: string) {
    setProblem("");
    try {
      await operation();
    } catch {
      setProblem(failure);
    }
  }
  if (!documents)
    return problem ? (
      <p role="alert">{problem}</p>
    ) : (
      <p className="km-skeleton" role="status">
        Carregando arquivos…
      </p>
    );
  return (
    <>
      {problem && <p role="alert">{problem}</p>}
      {source.skipped > 0 && (
        <p>
          {source.skipped === 1
            ? "1 arquivo da origem não foi lido"
            : source.skipped + " arquivos da origem não foram lidos"}{" "}
          porque o tipo não é aceito ou fica em pasta de sistema, como código e
          imagens.
        </p>
      )}
      {!documents.length && (
        <p>
          {["denied", "disabled", "checking"].includes(source.state)
            ? "Os arquivos voltam a aparecer quando a origem voltar a permitir a leitura."
            : "Nenhum arquivo por aqui ainda."}
        </p>
      )}
      <ul className="km-source-files">
        {documents.map((document) => (
          <li key={document.key}>
            <div>
              <strong>{document.title}</strong>
              <span className="km-source-state" data-state={document.state}>
                {document.state === "processing" && partly(document.stages)
                  ? "Disponível em parte"
                  : (documentStates[document.state] ?? document.state)}
              </span>
              {document.size !== null && (
                <small>{fileSize(document.size)}</small>
              )}
              {document.state !== "ready" &&
                (document.error || document.state !== "processing") && (
                  <p>
                    {documentHelp[document.error ?? ""] ?? otherProblem}
                    {document.earlier &&
                      " A versão anterior continua nas respostas."}
                  </p>
                )}
              {document.state === "processing" && partly(document.stages) && (
                <p>
                  O começo do arquivo já responde no Chat. O resto entra aos
                  poucos.
                </p>
              )}
              {!!document.stages.length &&
                (document.state === "processing" ? (
                  <FileProgress
                    working
                    stages={document.stages}
                    unread={document.unreadPages}
                  />
                ) : (
                  <details>
                    <summary>O que foi feito</summary>
                    <FileProgress
                      working={false}
                      stages={document.stages}
                      unread={document.unreadPages}
                    />
                  </details>
                ))}
              {document.state === "ready" && document.unreadPages > 0 && (
                <p>
                  {document.unreadPages === 1
                    ? "1 página não tem texto e ficou de fora."
                    : document.unreadPages +
                      " páginas não têm texto e ficaram de fora."}
                </p>
              )}
            </div>
            <div className="km-source-actions">
              {document.url ? (
                <a href={document.url} target="_blank" rel="noreferrer">
                  <ExternalLink size={14} aria-hidden="true" /> Abrir original
                </a>
              ) : (
                document.id &&
                (document.state === "ready" || document.earlier) && (
                  <ActionButton
                    onClick={() =>
                      void act(
                        () => openOriginal(token, document.id!),
                        "Não foi possível abrir o arquivo.",
                      )
                    }
                  >
                    <Download size={14} aria-hidden="true" /> Baixar original
                  </ActionButton>
                )
              )}
              {document.id &&
                (document.state === "ready" || document.earlier) && (
                  <DocumentHistory
                    token={token}
                    page={document.id}
                    title={document.title}
                  />
                )}
              {source.manage &&
                source.provider === "upload" &&
                (removing === document.key ? (
                  <ActionButton
                    kind="danger"
                    onClick={() =>
                      void act(async () => {
                        await send(
                          token,
                          `/sources/${source.id}/documents?${new URLSearchParams({ key: document.key })}`,
                          "DELETE",
                        );
                        setRemoving("");
                        await load();
                        await onChanged();
                      }, "Não foi possível excluir o arquivo.")
                    }
                  >
                    Confirmar exclusão
                  </ActionButton>
                ) : (
                  <ActionButton
                    kind="icon"
                    aria-label={"Excluir " + document.title}
                    onClick={() => setRemoving(document.key)}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                  </ActionButton>
                ))}
            </div>
          </li>
        ))}
      </ul>
    </>
  );
}

function SourceCard({
  token,
  source,
  onChanged,
}: {
  token: string;
  source: Source;
  onChanged: () => Promise<void>;
}) {
  const [files, setFiles] = useState(false);
  const [panel, setPanel] = useState<"key" | "disconnect">();
  const [message, setMessage] = useState("");
  const [problem, setProblem] = useState("");
  const heading = useId();
  const connected = source.provider !== "upload";
  const Icon =
    source.provider === "github"
      ? GitBranch
      : ["gcs", "drive"].includes(source.provider)
        ? Cloud
        : FileUp;
  const advice = sourceAdvice(source);
  function act(operation: () => Promise<unknown>, done: string) {
    setMessage("");
    setProblem("");
    void (async () => {
      try {
        await operation();
      } catch (error) {
        setProblem(
          error instanceof RequestError && error.status === 400
            ? "A chave não está no formato esperado."
            : "Não foi possível concluir. Tente de novo.",
        );
        return;
      }
      setPanel(undefined);
      setMessage(done);
      await onChanged();
    })().catch(() => setProblem("Não foi possível concluir. Tente de novo."));
  }
  return (
    <li className="km-source-card" aria-labelledby={heading}>
      <header>
        <Icon size={18} aria-hidden="true" />
        <div>
          <h4 id={heading}>{source.title}</h4>
          <small>
            {connected ? providerNames[source.provider] + " · " : ""}Espaço{" "}
            {source.space.title}
          </small>
        </div>
        <span className="km-source-state" data-state={source.state}>
          {sourceStates[source.state] ?? source.state}
        </span>
      </header>
      <p>
        {source.ready} de {source.files}{" "}
        {source.files === 1 ? "arquivo disponível" : "arquivos disponíveis"}
        {source.processing > 0 && `, ${source.processing} em processamento`}
        {source.syncedAt &&
          `. Última leitura em ${new Date(source.syncedAt).toLocaleString("pt-BR", { dateStyle: "short", timeStyle: "short" })}`}
        .
      </p>
      {advice && <p className="km-source-advice">{advice}</p>}
      <div className="km-source-actions">
        <ActionButton aria-expanded={files} onClick={() => setFiles(!files)}>
          {files ? "Ocultar arquivos" : "Ver arquivos"}
        </ActionButton>
        {source.manage && source.retryable > 0 && (
          <ActionButton
            onClick={() =>
              act(
                () => send(token, `/sources/${source.id}/retries`, "POST", {}),
                "Nova tentativa iniciada.",
              )
            }
          >
            Tentar de novo
          </ActionButton>
        )}
        {source.manage && connected && (
          <>
            <ActionButton
              onClick={() =>
                act(
                  () => send(token, `/sources/${source.id}/sync`, "POST", {}),
                  "Leitura pedida. As mudanças aparecem em instantes.",
                )
              }
            >
              <RefreshCw size={14} aria-hidden="true" /> Atualizar agora
            </ActionButton>
            <ActionButton
              aria-expanded={panel === "key"}
              onClick={() => setPanel(panel === "key" ? undefined : "key")}
            >
              {source.hasCredential ? "Trocar chave" : "Adicionar chave"}
            </ActionButton>
            <ActionButton
              aria-expanded={panel === "disconnect"}
              onClick={() =>
                setPanel(panel === "disconnect" ? undefined : "disconnect")
              }
            >
              Desconectar
            </ActionButton>
          </>
        )}
      </div>
      {panel === "key" && (
        <form
          className="km-source-form"
          aria-label={"Chave de " + source.title}
          onSubmit={(event) => {
            event.preventDefault();
            const credential = String(
              new FormData(event.currentTarget).get("credential"),
            );
            act(
              () =>
                send(token, `/sources/${source.id}/credential`, "PUT", {
                  credential,
                }),
              "Chave guardada. A leitura começa em instantes.",
            );
          }}
        >
          <KeyField provider={source.provider} required />
          <ActionButton kind="primary" type="submit">
            Guardar chave
          </ActionButton>
        </form>
      )}
      {panel === "disconnect" && (
        <div className="km-source-form">
          <p>
            Os textos lidos desta fonte serão apagados daqui e deixam de
            aparecer nas respostas. Respostas que usaram a fonte deixam de
            abrir. Nada muda na origem.
          </p>
          <ActionButton
            kind="danger"
            onClick={() =>
              act(
                () => send(token, `/sources/${source.id}`, "DELETE"),
                "Fonte desconectada.",
              )
            }
          >
            Desconectar e apagar
          </ActionButton>
        </div>
      )}
      {message && <p role="status">{message}</p>}
      {problem && <p role="alert">{problem}</p>}
      {files && (
        <SourceFiles token={token} source={source} onChanged={onChanged} />
      )}
    </li>
  );
}

export function Sources({
  token,
  adding = false,
  onWiki,
}: {
  token: string;
  adding?: boolean;
  onWiki: () => void;
}) {
  const [overview, setOverview] = useState<Overview>();
  const [failed, setFailed] = useState(false);
  const [open, setOpen] = useState(adding);
  const [path, setPath] = useState<"file" | "connect">();
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const load = useCallback(async () => {
    try {
      const result = await send<Overview>(token, "/sources");
      if (!live.current) return;
      setOverview(result);
      setFailed(false);
    } catch {
      if (live.current) setFailed(true);
    }
  }, [token]);
  useEffect(() => void load(), [load]);
  const working = overview?.sources.some(
    ({ state, processing }) => state === "processing" || processing > 0,
  );
  useEffect(() => {
    const timer = setInterval(() => void load(), working ? 3000 : 20000);
    return () => clearInterval(timer);
  }, [load, working]);

  const uploads = useUploads();
  const received = uploads.filter(({ state }) => state === "done").length;
  useEffect(() => {
    if (received) void load();
  }, [received, load]);
  const uploadable = overview?.spaces.filter(({ upload }) => upload) ?? [];
  const connectable = overview?.spaces.filter(({ connect }) => connect) ?? [];
  const close = () => {
    setOpen(false);
    setPath(undefined);
  };
  return (
    <div className="km-sources">
      <ActionButton
        kind="primary"
        className="km-primary-action"
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
      >
        Adicionar conhecimento
      </ActionButton>
      {open && (
        <ActionDrawer title="Adicionar conhecimento" onClose={close}>
          {!path ? (
            <div className="km-source-paths">
              <button type="button" onClick={() => setPath("file")}>
                <FileUp size={20} aria-hidden="true" />
                <strong>Enviar arquivo</strong>
                <span>PDF, Word, planilha, texto ou transcrição.</span>
              </button>
              <button type="button" onClick={() => setPath("connect")}>
                <Plug size={20} aria-hidden="true" />
                <strong>Conectar uma fonte</strong>
                <span>
                  Um repositório do GitHub, um bucket ou uma pasta do Google
                  Drive, com atualização automática.
                </span>
              </button>
              <button type="button" onClick={onWiki}>
                <BookOpen size={20} aria-hidden="true" />
                <strong>Escrever na Wiki</strong>
                <span>Crie um documento com a sua equipe.</span>
              </button>
            </div>
          ) : (
            <>
              <ActionButton kind="ghost" onClick={() => setPath(undefined)}>
                Voltar às opções
              </ActionButton>
              {!overview ? (
                <p role="status">Carregando…</p>
              ) : path === "connect" ? (
                <Connect
                  token={token}
                  spaces={connectable}
                  providers={overview.providers}
                  onConnected={load}
                />
              ) : uploadable.length ? (
                <SendFiles spaces={uploadable} onSent={load} />
              ) : (
                <CreateSpace token={token} onCreated={load} />
              )}
              {overview?.spaces.some(({ approval }) => approval) && (
                <p>
                  Espaços que exigem aprovação não aparecem aqui: neles, o
                  conteúdo entra pela Wiki e passa por revisão.
                </p>
              )}
            </>
          )}
        </ActionDrawer>
      )}
      {!open && <UploadList />}
      <InterruptedList token={token} changed={uploads.length} />
      {failed && (
        <p role="alert">
          Não foi possível consultar as fontes.{" "}
          <button type="button" onClick={() => void load()}>
            Tentar novamente
          </button>
        </p>
      )}
      {!overview ? (
        !failed && (
          <p className="km-skeleton" role="status">
            Carregando fontes…
          </p>
        )
      ) : overview.sources.length ? (
        <ul className="km-source-list" aria-label="Fontes de conhecimento">
          {overview.sources.map((source) => (
            <SourceCard
              key={source.id}
              token={token}
              source={source}
              onChanged={load}
            />
          ))}
        </ul>
      ) : (
        <div className="km-empty">
          <strong>Nenhuma fonte ainda</strong>
          <p>
            Envie um arquivo ou conecte uma fonte. Assim que ela ficar
            disponível, o Chat responde citando o original.
          </p>
        </div>
      )}
    </div>
  );
}
