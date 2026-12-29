import { ActionButton, TaskDrawer } from "./module-experience";
import "./console-layout.css";
import { EventTable, type AuditEvent } from "./event-table";
import { Invitations } from "./invitations";
import { abilityLabel, stateLabel } from "./labels";
import { ServiceAdministration, type Client } from "./service-administration";
import { ConnectorControl, useConnectors } from "./platform-connectors";
import { LocalAiControl, useLocalAi } from "./platform-local-ai";
import { useEffect, useState, type FormEvent } from "react";

type Request = <T>(
  path: string,
  method?: string,
  body?: Record<string, unknown>,
) => Promise<T>;
type Company = {
  tenant_id: string;
  name: string;
  state: string;
  member_count: string;
  plan: string;
  onboarding_guide: boolean;
};
type Member = {
  id: string;
  name: string;
  email: string;
  state: string;
  admin: boolean;
};
type Role = { id: string; name: string };
type Entitlements = {
  plan: string;
  expires_at: string | null;
  member_limit: number;
  storage_bytes: string;
  credit_cents: number;
  credit_remaining_cents: number;
};
type Group = { id: string; name: string };

type MemberGrant = {
  id: string;
  member_id: string | null;
  group_id: string | null;
  client_id: string | null;
  role_id: string;
  resource_id: string | null;
  effect: "allow" | "deny";
};

type SecurityPolicy = {
  session_limit: number;
  require_mfa: boolean;
};

type Branding = { label: string; accent: string };
const reason = (error: unknown) =>
  error instanceof Error
    ? error.message
    : "Não foi possível concluir. Tente de novo.";

export function PlatformAdministration({ request }: { request: Request }) {
  const [page, setPage] = useState<Company[]>([]);
  const [deploymentJobs, setDeploymentJobs] = useState<
    { id: string; kind: string; state: string }[]
  >([]);
  const [deploymentKind, setDeploymentKind] = useState("migration");
  const [deploymentKey, setDeploymentKey] = useState(() => crypto.randomUUID());
  const [platformEvents, setPlatformEvents] = useState<AuditEvent[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [invitation, setInvitation] = useState("");
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const localAi = useLocalAi(request);
  const connectors = useConnectors(request);
  useEffect(() => {
    let current = true;
    void request<{ tenants: Company[]; next: string | null }>(
      "/platform/tenants",
    ).then(
      (result) => {
        if (!current) return;
        setPage(result.tenants);
        setNext(result.next);
      },
      (error) => {
        if (current) setError(reason(error));
      },
    );
    return () => {
      current = false;
    };
  }, [request]);

  async function refreshDeploymentJobs() {
    setDeploymentJobs(await request("/platform/deployment-requests"));
  }

  async function submitDeployment(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    const deploymentId = String(fields.get("deploymentId"));
    setBusy(true);
    setError("");
    try {
      const common = {
        requestId: deploymentKey,
        tenantId: fields.get("tenantId"),
      };
      if (deploymentKind === "migration")
        await request(
          "/deployments/" + encodeURIComponent(deploymentId) + "/migrations",
          "POST",
          common,
        );
      else
        await request("/restore-runs", "POST", {
          ...common,
          deploymentId,
          artifactId: fields.get("artifactId"),
        });
      await refreshDeploymentJobs();
      setDeploymentKey(crypto.randomUUID());
    } catch (error) {
      setError(reason(error));
    } finally {
      setBusy(false);
    }
  }

  async function cancelDeployment(id: string) {
    if (!window.confirm("Cancelar esta solicitação?")) return;
    try {
      await request("/platform/deployment-requests/" + id, "DELETE");
      await refreshDeploymentJobs();
    } catch (error) {
      setError(reason(error));
    }
  }

  async function more() {
    if (!next) return;
    setBusy(true);
    setError("");
    try {
      const result = await request<{ tenants: Company[]; next: string | null }>(
        "/platform/tenants?after=" + encodeURIComponent(next),
      );
      setPage((rows) => [...rows, ...result.tenants]);
      setNext(result.next);
    } catch (error) {
      setError(reason(error));
    } finally {
      setBusy(false);
    }
  }

  async function toggleGuide(company: Company) {
    const onboardingGuide = !company.onboarding_guide;
    if (!window.confirm("Alterar guia inicial de " + company.name + "?"))
      return;
    setBusy(true);
    setError("");
    try {
      await request(
        "/platform/tenants/" + company.tenant_id + "/flags",
        "PATCH",
        {
          onboardingGuide,
        },
      );
      setPage((rows) =>
        rows.map((row) =>
          row.tenant_id === company.tenant_id
            ? { ...row, onboarding_guide: onboardingGuide }
            : row,
        ),
      );
    } catch (error) {
      setError(reason(error));
    } finally {
      setBusy(false);
    }
  }

  async function convertTrial(company: Company) {
    if (!window.confirm("Converter o trial de " + company.name + "?")) return;
    setBusy(true);
    setError("");
    try {
      await request(
        "/platform/tenants/" + company.tenant_id + "/trial-conversion",
        "POST",
      );
      setPage((rows) =>
        rows.map((row) =>
          row.tenant_id === company.tenant_id
            ? { ...row, plan: "standard" }
            : row,
        ),
      );
    } catch (error) {
      setError(reason(error));
    } finally {
      setBusy(false);
    }
  }

  async function lifecycle(company: Company) {
    const state = company.state === "active" ? "suspended" : "active";
    const verb = state === "suspended" ? "Suspender" : "Reativar";
    if (!window.confirm(verb + " " + company.name + "?")) return;
    setBusy(true);
    setError("");
    try {
      await request(
        "/platform/tenants/" + company.tenant_id + "/lifecycle",
        "PATCH",
        { state },
      );
      setPage((rows) =>
        rows.map((row) =>
          row.tenant_id === company.tenant_id ? { ...row, state } : row,
        ),
      );
    } catch (error) {
      setError(reason(error));
    } finally {
      setBusy(false);
    }
  }

  async function quotas(event: FormEvent<HTMLFormElement>, company: Company) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    try {
      await request(
        "/platform/tenants/" + company.tenant_id + "/quotas",
        "PATCH",
        {
          memberLimit: Number(fields.get("members")),
          storageBytes: Number(fields.get("storage")) * 1048576,
        },
      );
      setError("Limites salvos.");
    } catch (error) {
      setError(reason(error));
    } finally {
      setBusy(false);
    }
  }

  async function provision(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    setBusy(true);
    setError("");
    setInvitation("");
    try {
      const result = await request<{ proof: string }>(
        fields.get("plan") === "trial" ? "/trials" : "/tenant-provisioning",
        "POST",
        {
          requestId,
          name: fields.get("company"),
          email: fields.get("email"),
          owner: fields.get("owner"),
          termsRevision: "v1",
        },
      );
      const link = new URL("/", location.origin);
      link.hash = new URLSearchParams({
        convite: result.proof,
        termos: "v1",
      }).toString();
      setInvitation(link.href);
      setRequestId(crypto.randomUUID());
    } catch (error) {
      setError(reason(error));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="km-console" aria-label="Console da plataforma">
      <h2>Plataforma</h2>
      <button
        type="button"
        onClick={() => {
          void request<AuditEvent[]>("/platform/audit")
            .then(setPlatformEvents)
            .catch((error) => setError(reason(error)));
        }}
      >
        Consultar auditoria das minhas operações
      </button>
      {!!platformEvents.length && <EventTable events={platformEvents} />}
      <details>
        <summary>Avançado: implantação e restauração</summary>
        <form onSubmit={(event) => void submitDeployment(event)}>
          <label>
            Operação
            <select
              value={deploymentKind}
              onChange={(event) => setDeploymentKind(event.target.value)}
            >
              <option value="migration">Migração</option>
              <option value="restore">Restauração</option>
            </select>
          </label>
          <label>
            Empresa
            <select name="tenantId" required>
              {page.map((company) => (
                <option key={company.tenant_id} value={company.tenant_id}>
                  {company.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Identificador da implantação <input name="deploymentId" required />
          </label>
          {deploymentKind === "restore" && (
            <label>
              Identificador do backup <input name="artifactId" required />
            </label>
          )}
          <button disabled={busy || !page.length}>Registrar solicitação</button>
        </form>
        <button
          type="button"
          onClick={() => {
            void refreshDeploymentJobs().catch((error) =>
              setError(reason(error)),
            );
          }}
        >
          Atualizar solicitações
        </button>
        <ul>
          {deploymentJobs.map((job) => (
            <li key={job.id}>
              {job.kind === "migration" ? "Migração" : "Restauração"} ·{" "}
              {stateLabel(job.state)}{" "}
              {job.state === "requested" && (
                <button
                  type="button"
                  onClick={() => void cancelDeployment(job.id)}
                >
                  Cancelar
                </button>
              )}
            </li>
          ))}
        </ul>
      </details>
      <TaskDrawer title="Provisionar empresa">
        {error && <p role="alert">{error}</p>}
        <form onSubmit={(event) => void provision(event)}>
          <fieldset disabled={busy}>
            <legend>Provisionar empresa</legend>
            <label>
              Empresa <input name="company" required maxLength={160} />
            </label>
            <label>
              Responsável <input name="owner" required maxLength={160} />
            </label>
            <label>
              E-mail de convite <input type="email" name="email" required />
            </label>
            <label>
              Plano{" "}
              <select name="plan">
                <option value="trial">
                  Avaliação gratuita, 14 dias, 10 pessoas, 1 GB e R$ 20
                </option>
                <option value="standard">Padrão</option>
              </select>
            </label>
            <label>
              <input type="checkbox" required /> Registrar termos versão v1
            </label>
            <button>Provisionar e gerar convite</button>
          </fieldset>
        </form>{" "}
      </TaskDrawer>

      {invitation && (
        <label>
          Link do convite <input readOnly value={invitation} />
        </label>
      )}
      {error && <p role="alert">{error}</p>}
      {localAi.notice}
      {connectors.problem && <p role="alert">{connectors.problem}</p>}
      <div className="km-table-scroll">
        <table className="km-data-table">
          <thead>
            <tr>
              <th scope="col">Empresa</th>
              <th scope="col">Pessoas ativas</th>
              <th scope="col">Plano</th>
              <th scope="col">Situação</th>
              <th scope="col">IA local</th>
              <th scope="col">Conectores</th>
              <th scope="col">Ações</th>
            </tr>
          </thead>
          <tbody>
            {page.map((company) => (
              <tr key={company.tenant_id}>
                <td>{company.name}</td>
                <td>{company.member_count}</td>
                <td>{stateLabel(company.plan)}</td>
                <td>{stateLabel(company.state)}</td>
                <td>
                  <LocalAiControl company={company} control={localAi} />
                </td>
                <td>
                  <ConnectorControl company={company} control={connectors} />
                </td>
                <td>
                  {company.state !== "closed" && (
                    <>
                      <button
                        disabled={busy}
                        onClick={() => void lifecycle(company)}
                      >
                        {company.state === "active" ? "Suspender" : "Reativar"}
                      </button>
                      {company.plan === "trial" && (
                        <button
                          disabled={busy}
                          onClick={() => void convertTrial(company)}
                        >
                          Passar para o plano padrão
                        </button>
                      )}
                      <details>
                        <summary>Limites e guia</summary>
                        <button
                          disabled={busy}
                          onClick={() => void toggleGuide(company)}
                        >
                          {company.onboarding_guide
                            ? "Ocultar guia inicial"
                            : "Exibir guia inicial"}
                        </button>
                        <form onSubmit={(event) => void quotas(event, company)}>
                          <label>
                            Colaboradores{" "}
                            <input
                              name="members"
                              type="number"
                              min={1}
                              max={10000}
                              required
                            />
                          </label>
                          <label>
                            Armazenamento em MiB{" "}
                            <input
                              name="storage"
                              type="number"
                              min={1}
                              max={102400}
                              required
                            />
                          </label>
                          <button disabled={busy}>Aplicar limites</button>
                        </form>
                      </details>
                    </>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {next && (
        <button disabled={busy} onClick={() => void more()}>
          Ver mais empresas
        </button>
      )}
    </section>
  );
}

export function CompanyAdministration({
  request,
  pane,
  onBranding,
}: {
  request: Request;
  pane: string;
  onBranding: (branding: Branding) => void;
}) {
  const [members, setMembers] = useState<Member[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [grantRole, setGrantRole] = useState("");
  const [grantEffect, setGrantEffect] = useState("allow");
  const [eligibleRole, setEligibleRole] = useState("");
  const [blockedRole, setBlockedRole] = useState("");
  useEffect(() => {
    if (!grantRole || grantEffect !== "allow") return;
    let active = true;
    void request<{ allowed: boolean }>("/grants/eligibility", "POST", {
      roleId: grantRole,
    }).then(
      ({ allowed }) => {
        if (!active) return;
        if (allowed) setEligibleRole(grantRole);
        else setBlockedRole(grantRole);
      },
      () => {
        if (active) setBlockedRole(grantRole);
      },
    );
    return () => {
      active = false;
    };
  }, [grantEffect, grantRole, request]);
  const canAssign =
    grantRole !== "" && (grantEffect === "deny" || grantRole === eligibleRole);
  const [actions, setActions] = useState<string[]>([]);
  const [entitlements, setEntitlements] = useState<Entitlements | null>(null);
  const [brand, setBrand] = useState<Branding>();
  const [security, setSecurity] = useState<SecurityPolicy>();
  const [grants, setGrants] = useState<MemberGrant[]>([]);
  const [groups, setGroups] = useState<Group[]>([]);
  const [clients, setClients] = useState<Client[]>([]);
  const [group, setGroup] = useState<{ id: string; members: string[] }>();
  const [events, setEvents] = useState<AuditEvent[]>([]);
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    void Promise.all([
      request<Member[]>("/members"),
      request<Role[]>("/roles"),
      request<Branding>("/organization/branding"),
      request<Entitlements | null>("/organization/entitlements"),
      request<SecurityPolicy>("/organization/security").catch(() => undefined),
      request<MemberGrant[]>("/grants").catch(() => []),
      request<Group[]>("/groups").catch(() => []),
      request<string[]>("/role-actions").catch(() => []),
    ]).then(
      ([
        people,
        permissions,
        appearance,
        limits,
        configuration,
        assignments,
        teamGroups,
        assignableActions,
      ]) => {
        if (!current) return;
        setMembers(people);
        setRoles(permissions);
        setBrand(appearance);
        setEntitlements(limits);
        setSecurity(configuration);
        setGrants(assignments);
        setGroups(teamGroups);
        setActions(assignableActions);
      },
      (error) => {
        if (current) setError(reason(error));
      },
    );
    return () => {
      current = false;
    };
  }, [request]);

  async function act(
    action: () => Promise<void>,
    done = "Alteração concluída.",
  ) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await action();
      setStatus(done);
    } catch (error) {
      setError(reason(error));
    } finally {
      setBusy(false);
    }
  }

  function submit(
    event: FormEvent<HTMLFormElement>,
    action: (fields: FormData) => Promise<void>,
  ) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void act(() => action(fields));
  }

  return (
    <section className="km-console" aria-label="Administração da empresa">
      {pane === "security" && security && (
        <form
          onSubmit={(event) =>
            submit(event, async (fields) => {
              await request("/organization/security", "PATCH", {
                sessionLimit: Number(fields.get("sessionLimit")),
                requireMfa: fields.has("requireMfa"),
              });
              setSecurity(
                await request<SecurityPolicy>("/organization/security"),
              );
            })
          }
        >
          <h3>Política de acesso</h3>
          <label>
            Sessões simultâneas por colaborador
            <input
              name="sessionLimit"
              type="number"
              min={1}
              max={50}
              defaultValue={security.session_limit}
              required
            />
          </label>
          <label>
            <input
              name="requireMfa"
              type="checkbox"
              defaultChecked={security.require_mfa}
            />
            Exigir autenticação em dois fatores
          </label>
          <button disabled={busy}>Salvar política</button>
        </form>
      )}
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
      {pane === "settings" && entitlements && (
        <section aria-label="Plano e limites">
          <h3>Plano e limites</h3>
          <dl>
            <dt>Plano</dt>
            <dd>{stateLabel(entitlements.plan)}</dd>
            <dt>Colaboradores</dt>
            <dd>{entitlements.member_limit}</dd>
            <dt>Armazenamento</dt>
            <dd>
              {(Number(entitlements.storage_bytes) / 1024 ** 3).toLocaleString(
                "pt-BR",
                { maximumFractionDigits: 1 },
              )}{" "}
              GB
            </dd>
            <dt>Crédito inicial</dt>
            <dd>
              {(entitlements.credit_cents / 100).toLocaleString("pt-BR", {
                style: "currency",
                currency: "BRL",
              })}
            </dd>
            {entitlements.plan === "trial" && (
              <>
                <dt>Saldo para modelos remotos</dt>
                <dd>
                  {(entitlements.credit_remaining_cents / 100).toLocaleString(
                    "pt-BR",
                    {
                      style: "currency",
                      currency: "BRL",
                    },
                  )}
                </dd>
              </>
            )}
            {entitlements.expires_at && (
              <>
                <dt>Validade</dt>
                <dd>
                  {new Date(entitlements.expires_at).toLocaleDateString(
                    "pt-BR",
                  )}
                </dd>
              </>
            )}
          </dl>
        </section>
      )}
      <div hidden={pane !== "members"}>
        <Invitations request={request} />
        <h3>Pessoas</h3>
        <div className="km-table-scroll">
          <table className="km-data-table">
            <thead>
              <tr>
                <th scope="col">Pessoa</th>
                <th scope="col">Papéis</th>
                <th scope="col">Situação</th>
                <th scope="col">Ações</th>
              </tr>
            </thead>
            <tbody>
              {members.map((member) => (
                <tr key={member.id}>
                  <td>
                    {member.name}
                    <br />
                    <small>{member.email}</small>
                  </td>
                  <td>
                    {[
                      ...(member.admin ? ["Administração"] : []),
                      ...grants
                        .filter(
                          (grant) =>
                            grant.member_id === member.id &&
                            grant.effect === "allow" &&
                            !grant.resource_id,
                        )
                        .flatMap(
                          (grant) =>
                            roles.find(({ id }) => id === grant.role_id)
                              ?.name ?? [],
                        ),
                    ].join(", ") || "Sem papel direto"}
                  </td>
                  <td>{stateLabel(member.state)}</td>
                  <td>
                    {member.state !== "closed" && (
                      <ActionButton
                        kind={
                          member.state === "active" ? "danger" : "secondary"
                        }
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const state =
                            member.state === "active" ? "suspended" : "active";
                          if (
                            !window.confirm(
                              "Alterar acesso de " + member.name + "?",
                            )
                          )
                            return;
                          void act(async () => {
                            await request("/members/" + member.id, "PATCH", {
                              state,
                            });
                            setMembers(await request<Member[]>("/members"));
                          });
                        }}
                      >
                        {member.state === "active" ? "Suspender" : "Reativar"}
                      </ActionButton>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      <div hidden={pane !== "groups"}>
        <TaskDrawer title="Novo grupo">
          {error && <p role="alert">{error}</p>}
          {status && <p role="status">{status}</p>}
          <form
            onSubmit={(event) =>
              submit(event, async (data) => {
                await request("/groups", "POST", { name: data.get("name") });
                setGroups(await request<Group[]>("/groups"));
              })
            }
          >
            <label>
              Nome do novo grupo
              <input name="name" required maxLength={160} />
            </label>
            <button disabled={busy}>Criar grupo</button>
          </form>
        </TaskDrawer>

        <ul>
          {groups.map((item) => (
            <li key={item.id}>
              <button
                type="button"
                onClick={() =>
                  void act(async () => {
                    const result = await request<{ members: string[] }>(
                      "/groups/" + item.id + "/members",
                    );
                    setGroup({ id: item.id, members: result.members });
                  })
                }
              >
                Editar membros de {item.name}
              </button>
            </li>
          ))}
        </ul>
        {group && (
          <form
            key={group.id}
            onSubmit={(event) =>
              submit(event, async (data) => {
                await request("/groups/" + group.id + "/members", "PATCH", {
                  members: data.getAll("members"),
                });
                setGroup(undefined);
              })
            }
          >
            <label>
              Colaboradores do grupo
              <select name="members" multiple defaultValue={group.members}>
                {members.map((member) => (
                  <option key={member.id} value={member.id}>
                    {member.name}
                  </option>
                ))}
              </select>
            </label>
            <button disabled={busy}>Salvar integrantes do grupo</button>
          </form>
        )}
        {actions.length > 0 && (
          <details>
            <summary>Avançado: criar um papel</summary>
            <form
              onSubmit={(event) =>
                submit(event, async (data) => {
                  await request("/roles", "POST", {
                    name: data.get("name"),
                    actions: data.getAll("actions"),
                    requireMfa: data.has("requireMfa"),
                  });
                  setRoles(await request<Role[]>("/roles"));
                })
              }
            >
              <label>
                Nome
                <input name="name" required maxLength={160} />
              </label>
              <label>
                Ações permitidas
                <select multiple name="actions" required>
                  {actions.map((action) => (
                    <option key={action} value={action}>
                      {abilityLabel(action)}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                <input name="requireMfa" type="checkbox" />
                Exigir autenticação em dois fatores
              </label>
              <button disabled={busy}>Criar papel</button>
            </form>
          </details>
        )}
      </div>
      <div hidden={pane !== "roles"}>
        <p>
          Para permitir um papel, você precisa ter autorização para delegar
          todas as suas permissões. A concessão é registrada na auditoria.
        </p>
        <form
          onSubmit={(event) =>
            submit(event, async (data) => {
              const [subjectKind, subjectId] = String(
                data.get("subject"),
              ).split(":");
              await request("/grants", "POST", {
                [subjectKind + "Id"]: subjectId,
                roleId: data.get("role"),
                effect: data.get("effect"),
              });
              setGrants(await request<MemberGrant[]>("/grants"));
            })
          }
        >
          <label>
            Colaborador, grupo ou serviço{" "}
            <select name="subject" required>
              <option value="">Selecione</option>
              {members.map((item) => (
                <option value={"member:" + item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
              {groups.map((item) => (
                <option value={"group:" + item.id} key={item.id}>
                  Grupo · {item.name}
                </option>
              ))}
              {clients
                .filter((item) => !item.revoked_at)
                .map((item) => (
                  <option value={"client:" + item.id} key={item.id}>
                    Serviço · {item.name}
                  </option>
                ))}
            </select>
          </label>
          <label>
            Papel{" "}
            <select
              name="role"
              required
              value={grantRole}
              onChange={(event) => {
                setEligibleRole("");
                setBlockedRole("");
                setGrantRole(event.currentTarget.value);
              }}
            >
              <option value="">Selecione</option>
              {roles.map((item) => (
                <option value={item.id} key={item.id}>
                  {item.name}
                </option>
              ))}
            </select>
          </label>
          <label>
            Efeito{" "}
            <select
              name="effect"
              value={grantEffect}
              onChange={(event) => {
                setEligibleRole("");
                setBlockedRole("");
                setGrantEffect(event.currentTarget.value);
              }}
            >
              <option value="allow">Permitir</option>
              <option value="deny">Negar</option>
            </select>
          </label>
          {grantRole &&
            grantEffect === "allow" &&
            blockedRole === grantRole && (
              <p role="status">
                Este papel exige permissões que você não pode delegar. Peça a
                uma pessoa autorizada que faça a concessão.
              </p>
            )}
          <button disabled={busy || !canAssign}>Salvar permissão</button>
        </form>
        <ul aria-label="Concessões de papéis">
          {grants
            .filter(
              (grant) => grant.member_id || grant.group_id || grant.client_id,
            )
            .map((grant) => (
              <li key={grant.id}>
                {members.find((member) => member.id === grant.member_id)
                  ?.name ??
                  groups.find((item) => item.id === grant.group_id)?.name ??
                  clients.find((item) => item.id === grant.client_id)?.name ??
                  "Colaborador, grupo ou serviço"}{" "}
                ·{" "}
                {roles.find((role) => role.id === grant.role_id)?.name ??
                  "Papel"}{" "}
                · {grant.effect === "allow" ? "Permitir" : "Negar"}{" "}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    if (!window.confirm("Remover esta concessão?")) return;
                    void act(async () => {
                      await request("/grants/" + grant.id, "DELETE");
                      setGrants(await request<MemberGrant[]>("/grants"));
                    });
                  }}
                >
                  Remover
                </button>
              </li>
            ))}
        </ul>
        <details>
          <summary>Avançado: credenciais para outros sistemas</summary>
          <ServiceAdministration request={request} onClients={setClients} />
        </details>
      </div>
      <div hidden={pane !== "settings"}>
        <h3 id="km-branding">Identidade visual</h3>
        {brand && (
          <form
            onSubmit={(event) =>
              submit(event, async (data) => {
                const result = await request<Branding>(
                  "/organization/branding",
                  "PATCH",
                  {
                    label: data.get("label"),
                    accent: data.get("accent"),
                  },
                );
                setBrand(result);
                onBranding(result);
              })
            }
          >
            <label>
              Nome exibido{" "}
              <input
                name="label"
                defaultValue={brand.label}
                required
                maxLength={80}
              />
            </label>
            <label>
              Cor{" "}
              <input type="color" name="accent" defaultValue={brand.accent} />
            </label>
            <p style={{ borderInlineStart: "4px solid " + brand.accent }}>
              {brand.label}
            </p>
            <button disabled={busy}>Salvar identidade visual</button>
          </form>
        )}
      </div>
      <div hidden={pane !== "audit"}>
        <button
          type="button"
          disabled={busy}
          onClick={() =>
            void act(async () => {
              setMembers(await request<Member[]>("/members"));
              setEvents(await request<AuditEvent[]>("/audit-events"));
            }, "")
          }
        >
          Consultar eventos
        </button>
        {!!events.length && <EventTable events={events} people={members} />}
      </div>
    </section>
  );
}
