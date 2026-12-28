import { useCallback, useEffect, useState } from "react";
import { ActionButton, TaskDrawer } from "./module-experience";

type Request = <T>(
  path: string,
  method?: string,
  body?: Record<string, unknown>,
) => Promise<T>;
type Pending = {
  id: string;
  name: string;
  email: string;
  role: string | null;
  expiresAt: string;
  expired: boolean;
};
type State = { pending: Pending[]; roles: { id: string; name: string }[] };

const abilities: Record<string, string> = {
  Leitor: "Lê e pergunta.",
  Comentarista: "Lê, pergunta e comenta.",
  Editor: "Lê, pergunta, escreve e publica.",
  Aprovador: "Lê, comenta e aprova publicações.",
  "Administrador de espaço": "Define quem acessa cada espaço.",
  "Gestor de conhecimento": "Cuida das fontes e da qualidade das respostas.",
  Financeiro: "Vê o consumo e os valores.",
  Auditor: "Vê o registro de atividades.",
};

function invitationLink(proof: string) {
  const link = new URL("/", location.origin);
  link.hash = new URLSearchParams({ convite: proof }).toString();
  return link.href;
}

function InvitationLink({ name, link }: { name: string; link: string }) {
  const [copied, setCopied] = useState(false);
  const onlyHere = ["localhost", "127.0.0.1", "[::1]"].includes(
    location.hostname,
  );
  return (
    <div className="km-source-form" role="group" aria-label="Link do convite">
      <label>
        Link para {name}
        <input readOnly value={link} onFocus={(e) => e.target.select()} />
        <small>
          Envie só para esta pessoa. Vale por 24 horas e funciona uma vez.
          {onlyHere &&
            " Este endereço abre apenas neste computador. Para convidar quem usa outro, abra o produto pelo endereço da rede."}
        </small>
      </label>
      {/* Browsers only allow copying on a secure address. */}
      {window.isSecureContext && (
        <ActionButton
          kind="primary"
          onClick={() =>
            void navigator.clipboard.writeText(link).then(
              () => setCopied(true),
              () => setCopied(false),
            )
          }
        >
          {copied ? "Link copiado" : "Copiar link"}
        </ActionButton>
      )}
    </div>
  );
}

export function Invitations({ request }: { request: Request }) {
  const [state, setState] = useState<State>();
  const [issued, setIssued] = useState<{ name: string; link: string }>();
  const [role, setRole] = useState<string>();
  const [problem, setProblem] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  const load = useCallback(
    async () => setState(await request<State>("/members/invitations")),
    [request],
  );
  useEffect(() => {
    let active = true;
    void request<State>("/members/invitations").then(
      (result) => {
        if (active) setState(result);
      },
      (error: Error) => {
        if (active) setProblem(error.message);
      },
    );
    return () => {
      active = false;
    };
  }, [request]);

  async function act(operation: () => Promise<void>) {
    setBusy(true);
    setProblem("");
    setStatus("");
    setIssued(undefined);
    try {
      await operation();
      await load();
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const roles = state?.roles ?? [];
  const chosen =
    roles.find(({ id }) => id === role) ??
    roles.find(({ name }) => name === "Leitor");
  const feedback = (
    <>
      {problem && <p role="alert">{problem}</p>}
      {status && <p role="status">{status}</p>}
      {issued && <InvitationLink {...issued} key={issued.link} />}
    </>
  );
  return (
    <section aria-label="Convites">
      <TaskDrawer title="Convidar pessoa">
        <form
          className="km-source-form"
          onSubmit={(event) => {
            event.preventDefault();
            const form = event.currentTarget;
            const fields = new FormData(form);
            const name = String(fields.get("name"));
            void act(async () => {
              const { proof } = await request<{ proof: string }>(
                "/members",
                "POST",
                {
                  name,
                  email: fields.get("email"),
                  ...(chosen ? { roleId: chosen.id } : {}),
                },
              );
              form.reset();
              setIssued({ name, link: invitationLink(proof) });
            });
          }}
        >
          <label>
            Nome <input name="name" required maxLength={160} />
          </label>
          <label>
            E-mail <input name="email" required type="email" />
          </label>
          {roles.length ? (
            <label>
              O que a pessoa poderá fazer
              <select
                value={chosen?.id ?? ""}
                required
                onChange={(event) => setRole(event.target.value)}
              >
                {!chosen && <option value="">Escolha</option>}
                {roles.map(({ id, name }) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
              {chosen && (
                <small>
                  {abilities[chosen.name] ??
                    "Papel criado pela sua organização."}{" "}
                  Vale para os espaços sem restrição.
                </small>
              )}
            </label>
          ) : (
            state && (
              <p>
                Seu papel não permite escolher o acesso. A pessoa entra sem
                acesso ao conteúdo até alguém definir.
              </p>
            )
          )}
          <ActionButton kind="primary" type="submit" disabled={busy || !state}>
            Criar convite
          </ActionButton>
        </form>
        {feedback}
      </TaskDrawer>
      {!!state?.pending.length && (
        <>
          <h3>Convites enviados</h3>
          {feedback}
          <div className="km-table-scroll">
            <table className="km-data-table">
              <thead>
                <tr>
                  <th scope="col">Pessoa</th>
                  <th scope="col">Papel</th>
                  <th scope="col">Situação</th>
                  <th scope="col">Ações</th>
                </tr>
              </thead>
              <tbody>
                {state.pending.map((item) => (
                  <tr key={item.id}>
                    <td>
                      {item.name}
                      <br />
                      <small>{item.email}</small>
                    </td>
                    <td>{item.role ?? "Sem papel"}</td>
                    <td>
                      {item.expired
                        ? "Vencido"
                        : "Aguardando até " +
                          new Date(item.expiresAt).toLocaleString("pt-BR", {
                            dateStyle: "short",
                            timeStyle: "short",
                          })}
                    </td>
                    <td>
                      <ActionButton
                        disabled={busy}
                        aria-label={"Reenviar convite de " + item.name}
                        onClick={() =>
                          void act(async () => {
                            const { proof } = await request<{ proof: string }>(
                              `/members/invitations/${item.id}/resend`,
                              "POST",
                              {},
                            );
                            setStatus(
                              "Novo link criado. O anterior deixou de valer.",
                            );
                            setIssued({
                              name: item.name,
                              link: invitationLink(proof),
                            });
                          })
                        }
                      >
                        Reenviar
                      </ActionButton>
                      <ActionButton
                        kind="danger"
                        disabled={busy}
                        aria-label={"Cancelar convite de " + item.name}
                        onClick={() =>
                          void act(async () => {
                            await request(
                              "/members/invitations/" + item.id,
                              "DELETE",
                            );
                            setStatus("Convite cancelado.");
                          })
                        }
                      >
                        Cancelar
                      </ActionButton>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </section>
  );
}
