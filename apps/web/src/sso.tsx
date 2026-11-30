import { useEffect, useState, type FormEvent } from "react";

type Provider = { id: string; name: string; protocol: "oidc" | "saml" };
type Registered = Provider & {
  enabled: boolean;
  verified_at: string | null;
  config: Record<string, unknown>;
  has_credential: boolean;
};
type Link = { id: string; name: string; revoked_at: string | null };

export async function federationRequest<T>(
  path: string,
  method = "GET",
  body?: object,
  token?: string,
) {
  const response = await fetch("/v1" + path, {
    method,
    credentials: "same-origin",
    headers: {
      ...(token ? { Authorization: "Bearer " + token } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
    signal: AbortSignal.timeout(15000),
  });
  if (!response.ok)
    throw new Error(
      "Operação de SSO recusada. Confira a configuração, a sessão e o acesso.",
    );
  return response.json() as Promise<T>;
}

export async function enterSso(
  tenant: string,
  provider: string,
  token?: string,
  invitation?: string,
) {
  const result = await federationRequest<{ url: string }>(
    "/sso/" +
      encodeURIComponent(provider) +
      "/start?" +
      new URLSearchParams({ tenant }),
    invitation ? "POST" : "GET",
    invitation ? { invitation } : undefined,
    token,
  );
  const url = new URL(result.url);
  if (url.protocol !== "https:") throw new Error("O provedor exige HTTPS.");
  location.assign(url.href);
}

export function SsoLogin({ tenant }: { tenant: string }) {
  const [invitation, setInvitation] = useState("");
  const [providers, setProviders] = useState<Provider[]>([]);
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  return (
    <details>
      <summary>Entrar com SSO</summary>
      <label>
        Código de vínculo assistido, se recebido{" "}
        <input
          type="password"
          autoComplete="off"
          value={invitation}
          onChange={(event) => setInvitation(event.currentTarget.value)}
        />
      </label>
      <button
        type="button"
        disabled={busy || !tenant.trim()}
        onClick={() => {
          setBusy(true);
          setStatus("");
          void federationRequest<Provider[]>(
            "/sso/providers?" + new URLSearchParams({ tenant }),
          )
            .then((rows) => {
              setProviders(rows);
              if (!rows.length)
                setStatus("O SSO não está disponível neste acesso.");
            })
            .catch(() =>
              setStatus("Não foi possível carregar as opções de SSO."),
            )
            .finally(() => setBusy(false));
        }}
      >
        Ver opções de SSO
      </button>
      <ul>
        {providers.map((row) => (
          <li key={row.id}>
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true);
                void enterSso(
                  tenant,
                  row.id,
                  undefined,
                  invitation.trim() || undefined,
                ).catch(() => {
                  setBusy(false);
                  setStatus("Não foi possível iniciar o SSO.");
                });
              }}
            >
              Entrar com {row.name}
            </button>
          </li>
        ))}
      </ul>
      {status && <p role="status">{status}</p>}
    </details>
  );
}

export function SsoSettings({
  tenant,
  token,
  admin,
  member,
}: {
  tenant: string;
  token: string;
  admin: boolean;
  member: string;
}) {
  const [available, setAvailable] = useState<Provider[]>([]);
  const [connections, setConnections] = useState<Registered[]>([]);
  const [links, setLinks] = useState<Link[]>([]);
  const [policy, setPolicy] = useState(false);
  const [editing, setEditing] = useState<Registered>();
  const [protocol, setProtocol] = useState<"oidc" | "saml">("oidc");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const [ticket, setTicket] = useState("");
  const [formVersion, setFormVersion] = useState(0);

  async function refresh() {
    const [linkRows, availableRows] = await Promise.all([
      federationRequest<Link[]>(
        "/external-identities",
        "GET",
        undefined,
        token,
      ),
      federationRequest<Provider[]>(
        "/sso/providers?" + new URLSearchParams({ tenant }),
      ),
    ]);
    setLinks(linkRows);
    setAvailable(availableRows);
    if (admin) {
      const [rows, rules] = await Promise.all([
        federationRequest<Registered[]>(
          "/idp-connections",
          "GET",
          undefined,
          token,
        ),
        federationRequest<{ require_sso: boolean }>(
          "/sso-policy",
          "GET",
          undefined,
          token,
        ),
      ]);
      setConnections(rows);
      setPolicy(rules.require_sso);
    }
  }

  async function act(
    fn: () => Promise<void>,
    success = "Configuração atualizada.",
  ) {
    setBusy(true);
    setStatus("");
    try {
      await fn();
      setStatus(success);
    } catch (error) {
      setStatus(
        error instanceof Error ? error.message : "Operação indisponível.",
      );
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    void refresh().catch(() =>
      setStatus("Não foi possível carregar a federação."),
    );
  }, [token, tenant, admin]);

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const field = (name: string) => String(form.get(name) ?? "").trim();
    const certificates =
      field("certificates").match(
        /-----BEGIN CERTIFICATE-----[\s\S]+?-----END CERTIFICATE-----/g,
      ) ?? [];
    void act(async () => {
      const config = {
        issuer: field("issuer"),
        entry: field("entry"),
        clientId: field("clientId"),
        groupAttribute: field("groupAttribute") || "groups",
        jit: form.has("jit"),
        groups: JSON.parse(field("groups") || "{}"),
        logoutUrl: field("logoutUrl") || null,
        ...(protocol === "oidc"
          ? {
              tokenUrl: field("tokenUrl"),
              jwksUrl: field("jwksUrl"),
              domain: field("domain") || null,
              tokenAuth: field("tokenAuth") || "post",
              tenantClaim: field("tenantClaim") || null,
            }
          : {
              certificates,
              signingCert: field("signingCert") || null,
              subjectAttribute: field("subjectAttribute") || null,
              emailAttribute: field("emailAttribute") || null,
              responseSigned: form.has("responseSigned"),
            }),
      };
      const secret = field("credential");
      await federationRequest(
        "/idp-connections" + (editing ? "/" + editing.id : ""),
        editing ? "PATCH" : "POST",
        {
          protocol,
          name: field("name"),
          config,
          ...(secret
            ? { credential: secret }
            : form.has("clearCredential")
              ? { credential: null }
              : {}),
        },
        token,
      );
      setEditing(undefined);
      setFormVersion((value) => value + 1);
      await refresh();
    });
  }

  const value = (key: string) =>
    typeof editing?.config[key] === "string" ? String(editing.config[key]) : "";
  const field = (name: string, label: string, required = false) => (
    <label key={name}>
      {label}{" "}
      <input name={name} defaultValue={value(name)} required={required} />
    </label>
  );

  return (
    <section aria-labelledby="sso-settings">
      <h2 id="sso-settings">Identidades federadas</h2>
      {status && <p role="status">{status}</p>}
      <form
        onSubmit={(event) => {
          event.preventDefault();
          const code = new FormData(event.currentTarget).get("code");
          event.currentTarget.reset();
          void act(async () => {
            await federationRequest("/mfa/step-up", "POST", { code }, token);
          }, "Verificação adicional concluída.");
        }}
      >
        <label>
          Código para operações sensíveis{" "}
          <input
            name="code"
            inputMode="numeric"
            autoComplete="one-time-code"
            required
          />
        </label>
        <button disabled={busy}>Confirmar verificação</button>
      </form>
      {!links.length && <p>Nenhuma identidade vinculada.</p>}
      <ul>
        {links
          .filter((link) => !link.revoked_at)
          .map((link) => (
            <li key={link.id}>
              {link.name}
              <button
                disabled={busy}
                onClick={() =>
                  void act(async () => {
                    await federationRequest(
                      "/external-identities/" + link.id,
                      "DELETE",
                      undefined,
                      token,
                    );
                    await refresh();
                  })
                }
              >
                Desvincular
              </button>
            </li>
          ))}
      </ul>
      <ul>
        {available.map((row) => (
          <li key={row.id}>
            <button
              disabled={busy}
              onClick={() => void act(() => enterSso(tenant, row.id, token))}
            >
              Vincular {row.name}
            </button>
          </li>
        ))}
      </ul>
      {admin && (
        <>
          <h3>Configuração da empresa</h3>
          <p>{policy ? "SSO obrigatório." : "Login local e SSO permitidos."}</p>
          <div className="chat-actions">
            <button
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await federationRequest(
                    "/sso-policy",
                    "PATCH",
                    { required: policy, emergencyMemberId: member },
                    token,
                  );
                  await refresh();
                })
              }
            >
              Definir minha conta como emergência
            </button>
            <button
              disabled={busy}
              onClick={() =>
                void act(async () => {
                  await federationRequest(
                    "/sso-policy",
                    "PATCH",
                    { required: !policy },
                    token,
                  );
                  await refresh();
                })
              }
            >
              {policy ? "Permitir login local" : "Exigir SSO"}
            </button>
          </div>
          {!!available.length && (
            <form
              onSubmit={(event) => {
                event.preventDefault();
                const values = new FormData(event.currentTarget);
                void act(async () => {
                  const result = await federationRequest<{ ticket: string }>(
                    "/external-identities/invitations",
                    "POST",
                    {
                      connectionId: values.get("connectionId"),
                      memberId: values.get("memberId"),
                      supersedeIdentityId:
                        values.get("supersedeIdentityId") || null,
                    },
                    token,
                  );
                  setTicket(result.ticket);
                }, "Código válido por 10 minutos. Entregue-o ao titular pelo canal aprovado.");
              }}
            >
              <label>
                Provedor do vínculo assistido{" "}
                <select name="connectionId">
                  {available.map((p) => (
                    <option value={p.id} key={p.id}>
                      {p.name}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                ID do usuário interno <input name="memberId" required />
              </label>
              <label>
                ID do vínculo revogado, para consolidação{" "}
                <input name="supersedeIdentityId" />
              </label>
              <button disabled={busy}>Gerar código de vínculo</button>
              {ticket && (
                <output aria-label="Código de vínculo">{ticket}</output>
              )}
            </form>
          )}
          <ul>
            {connections.map((row) => (
              <li key={row.id}>
                {row.name} ({row.protocol.toUpperCase()}) ·{" "}
                {row.enabled
                  ? "Ativo"
                  : row.verified_at
                    ? "Verificado"
                    : "Pendente"}
                <div className="chat-actions">
                  <button
                    disabled={busy}
                    onClick={() => {
                      setEditing(row);
                      setProtocol(row.protocol);
                      setFormVersion((v) => v + 1);
                    }}
                  >
                    Editar ou rotacionar
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        await federationRequest(
                          "/idp-connections/" + row.id + "/tests",
                          "POST",
                          {},
                          token,
                        );
                        await refresh();
                      })
                    }
                  >
                    Verificar configuração
                  </button>
                  <button
                    disabled={busy || !row.verified_at || row.enabled}
                    onClick={() =>
                      void act(async () => {
                        await federationRequest(
                          "/idp-connections/" + row.id + "/activate",
                          "POST",
                          {},
                          token,
                        );
                        await refresh();
                      })
                    }
                  >
                    Ativar
                  </button>
                  <button
                    disabled={busy}
                    onClick={() =>
                      void act(async () => {
                        await federationRequest(
                          "/idp-connections/" + row.id,
                          "DELETE",
                          undefined,
                          token,
                        );
                        await refresh();
                      })
                    }
                  >
                    Desativar
                  </button>
                  {row.protocol === "saml" && (
                    <a
                      href={
                        "/v1/sso/" +
                        row.id +
                        "/metadata?" +
                        new URLSearchParams({ tenant })
                      }
                    >
                      Metadados do SP
                    </a>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <form key={formVersion} onSubmit={submit}>
            <h3>{editing ? "Editar provedor" : "Novo provedor"}</h3>
            <label>
              Nome{" "}
              <input name="name" required defaultValue={editing?.name ?? ""} />
            </label>
            <label>
              Protocolo{" "}
              <select
                disabled={!!editing}
                value={protocol}
                onChange={(event) =>
                  setProtocol(
                    event.currentTarget.value === "saml" ? "saml" : "oidc",
                  )
                }
              >
                <option value="oidc">OIDC</option>
                <option value="saml">SAML 2.0</option>
              </select>
            </label>
            {field("issuer", "Emissor", true)}
            {field("entry", "URL de entrada", true)}
            {field(
              "clientId",
              protocol === "oidc" ? "Client ID" : "Entity ID do SP",
              true,
            )}
            {protocol === "oidc" ? (
              <>
                {field("tokenUrl", "Endpoint de tokens", true)}
                {field("jwksUrl", "Endpoint JWKS", true)}
                {field("domain", "Domínio Workspace")}
                {field("tenantClaim", "Tenant Entra")}
                <label>
                  Autenticação no endpoint de tokens{" "}
                  <select
                    name="tokenAuth"
                    defaultValue={value("tokenAuth") || "post"}
                  >
                    <option value="post">Formulário</option>
                    <option value="basic">HTTP Basic</option>
                  </select>
                </label>
                <label>
                  Segredo do cliente{" "}
                  <input name="credential" type="password" autoComplete="off" />
                </label>
                {!!editing?.has_credential && (
                  <label>
                    <input name="clearCredential" type="checkbox" /> Remover
                    segredo anterior
                  </label>
                )}
              </>
            ) : (
              <>
                <label>
                  Certificados do IdP em PEM{" "}
                  <textarea name="certificates" required />
                </label>
                <label>
                  Certificado público do SP em PEM{" "}
                  <textarea name="signingCert" />
                </label>
                <label>
                  Chave privada do SP em PEM{" "}
                  <textarea name="credential" autoComplete="off" />
                </label>
                {!!editing?.has_credential && (
                  <label>
                    <input name="clearCredential" type="checkbox" /> Remover
                    chave anterior
                  </label>
                )}
                {field("subjectAttribute", "Atributo estável do usuário")}
                {field("emailAttribute", "Atributo de e-mail")}
                <label>
                  <input
                    type="checkbox"
                    name="responseSigned"
                    defaultChecked={editing?.config.responseSigned !== false}
                  />{" "}
                  Exigir assinatura na resposta e na asserção
                </label>
              </>
            )}
            {field("logoutUrl", "URL de logout do provedor")}
            {field("groupAttribute", "Atributo de grupos")}
            <label>
              Mapa JSON de grupo externo para ID de grupo local{" "}
              <textarea
                name="groups"
                defaultValue={JSON.stringify(
                  editing?.config.groups ?? {},
                  null,
                  2,
                )}
              />
            </label>
            <label>
              <input
                name="jit"
                type="checkbox"
                defaultChecked={editing?.config.jit === true}
              />{" "}
              Criar usuários no primeiro acesso verificado
            </label>
            <button disabled={busy}>Salvar provedor</button>
            {editing && (
              <button
                type="button"
                onClick={() => {
                  setEditing(undefined);
                  setFormVersion((v) => v + 1);
                }}
              >
                Cancelar edição
              </button>
            )}
          </form>
        </>
      )}
    </section>
  );
}
