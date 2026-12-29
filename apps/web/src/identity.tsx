import {
  EmbeddingOverview,
  Help,
  ModuleLayout,
  ValueHome,
  modulePanes,
} from "./module-experience";
import { StandingNotice } from "./standing";
import { CompanyBilling } from "./company-billing";
import { ThemeControl } from "./theme-control";
import { WorkspaceNavigation, type Workspace } from "./workspace-navigation";
import { ChannelLinks } from "./channel-links";
import { Demo } from "./demo";
import {
  CompanyAdministration,
  PlatformAdministration,
} from "./administration";
import { PublicTrial } from "./public-trial";
import { OnboardingResources } from "./onboarding-resources";
import { NotificationPreferences, Notifications } from "./notifications";
import { Brand, TotpSetup } from "./access-design";
import { federationRequest, SsoLogin, SsoSettings } from "./sso";
import { ChatWeb } from "./chat";
import { Questions } from "./questions";
import { Sources } from "./sources";
import { AcceptInvitation } from "./accept-invitation";
import { refusal } from "./problem";
import { request, StepUp } from "./step-up";
import { Wiki } from "./wiki";
import { useSending } from "./uploads";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type FormEvent,
} from "react";

type Credentials = {
  accessToken: string;
  expiresIn: number;
  sessionId: string;
  // Absent when the browser keeps it in a protected cookie.
  refreshToken?: string;
  endsAt?: number;
};
type Profile = {
  id: string;
  ssoAdmin: boolean;
  name: string;
  email: string;
  tenant: string;
  mfaRequired: boolean;
  mfaEnrolled: boolean;
  billing: boolean;
};
type Session = { id: string; created_at: string };
type Login = Credentials | { challenge: string };

async function call<T>(
  path: string,
  method = "GET",
  data?: Record<string, unknown>,
  accessToken?: string,
  browserSession = false,
) {
  const response = await request(`/v1${path}`, {
    method,
    headers: {
      ...(data === undefined ? {} : { "Content-Type": "application/json" }),
      ...(accessToken ? { Authorization: `Bearer ${accessToken}` } : {}),
      ...(browserSession ? { "X-KM-Browser-Session": "1" } : {}),
    },
    ...(data === undefined ? {} : { body: JSON.stringify(data) }),
  });
  if (!response.ok) {
    // Before signing in, a refusal says only that the data did not match.
    if (!accessToken && [400, 401, 403].includes(response.status))
      throw new Error(
        "A operação foi recusada. Confira seus dados de acesso ou o código de verificação.",
      );
    throw await refusal(response);
  }
  return (await response.json()) as T;
}

async function refreshBrowserSession(
  refreshToken?: string,
): Promise<Credentials | null> {
  async function refresh() {
    const response = await fetch("/v1/sessions/refresh", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(refreshToken ? {} : { "X-KM-Browser-Session": "1" }),
      },
      body: JSON.stringify({ refreshToken }),
      // Sending a file may leave little of a slow connection for the answer.
      signal: AbortSignal.timeout(refreshToken ? 60000 : 12000),
    });
    if (response.status === 401) return null;
    if (!response.ok) throw new Error("Não foi possível renovar a sessão.");
    return (await response.json()) as Credentials;
  }
  return navigator.locks
    ? navigator.locks.request("km-session-refresh", refresh)
    : refresh();
}

// Loading the same access again does not extend it.
const timed = (session: Credentials): Credentials => ({
  endsAt: Date.now() + session.expiresIn * 1000,
  ...session,
});

export function Identity() {
  const [workspace, setWorkspace] = useState<Workspace>(() => {
    const route = new URLSearchParams(location.search);
    if (route.has("plataforma")) return "platform";
    return route.has("chat") ? "chat" : "wiki";
  });
  const [selectedPane, setSelectedPane] = useState<{
    module: Workspace;
    id: string;
  }>();
  const [homeDocument, setHomeDocument] = useState<string>();
  const [addingKnowledge, setAddingKnowledge] = useState(false);
  const [organization, setOrganization] = useState(
    () => new URLSearchParams(location.search).get("organizacao") ?? "",
  );
  const [hasDefault, setHasDefault] = useState(false);
  const [localAuth, setLocalAuth] = useState(false);
  const [restorePending, setRestorePending] = useState(true);
  const [cookieSession, setCookieSession] = useState(false);
  const [chooseOrganization, setChooseOrganization] = useState(false);
  const [notice, setNotice] = useState("");
  const organizationHint = organization.trim() || (hasDefault ? "local" : "");

  useEffect(() => {
    const abort = new AbortController();
    void fetch("/access-context", { signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) return;
        const context: {
          defaultWorkspace?: boolean;
          localAuth?: boolean;
          rememberedSession?: boolean;
        } = await response.json();
        if (abort.signal.aborted) return;
        setHasDefault(context.defaultWorkspace === true);
        setLocalAuth(context.localAuth === true);
        if (context.rememberedSession && !location.hash) {
          const session = await refreshBrowserSession();
          if (session && !abort.signal.aborted) {
            await load(session);
            setCookieSession(true);
          }
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!abort.signal.aborted) setRestorePending(false);
      });
    return () => abort.abort();
  }, []);
  const [showSso, setShowSso] = useState(false);
  const [credentials, setCredentials] = useState<Credentials>();
  const notificationToken = credentials?.accessToken;
  const notificationRequest = useCallback(
    (path: string, method?: string) =>
      call(path, method, undefined, notificationToken),
    [notificationToken],
  );
  const adminRequest = useCallback(
    <T,>(path: string, method?: string, data?: Record<string, unknown>) =>
      call<T>(path, method, data, notificationToken),
    [notificationToken],
  );
  const [branding, setBranding] = useState<{
    session: string;
    label: string;
    accent: string;
    test: boolean;
  }>();
  const [guideSession, setGuideSession] = useState<string>();
  const brandingSession = credentials?.sessionId;
  useEffect(() => {
    if (!brandingSession) return;
    let active = true;
    void adminRequest<{ label: string; accent: string; test: boolean }>(
      "/organization/branding",
    )
      .then((brand) => {
        if (active) setBranding({ session: brandingSession, ...brand });
      })
      .catch(() => {});
    void adminRequest<{ onboardingGuide: boolean }>("/organization/features")
      .then(({ onboardingGuide }) => {
        if (active)
          setGuideSession(onboardingGuide ? brandingSession : undefined);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, [adminRequest, brandingSession]);
  const [profile, setProfile] = useState<Profile>();
  const onboarding = !profile || (profile.mfaRequired && !profile.mfaEnrolled);
  const [sessions, setSessions] = useState<Session[]>([]);
  const [challenge, setChallenge] = useState<string>();
  const [uri, setUri] = useState<string>();
  const [codes, setCodes] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [invitation, setInvitation] = useState(
    () => new URLSearchParams(location.hash.slice(1)).get("convite") ?? "",
  );

  const [provisionTerms] = useState(
    () => new URLSearchParams(location.hash.slice(1)).get("termos") === "v1",
  );

  async function run(operation: () => Promise<void>) {
    setBusy(true);
    setMessage("");
    setNotice("");
    try {
      await operation();
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Serviço indisponível.",
      );
    } finally {
      setBusy(false);
    }
  }

  async function load(session: Credentials) {
    const current = await call<Profile>(
      "/me",
      "GET",
      undefined,
      session.accessToken,
    );
    setProfile(current);
    setCredentials(timed(session));
    setChallenge(undefined);
    setCode("");
  }

  useEffect(() => {
    if (!cookieSession || !credentials) return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function renew() {
      try {
        const session = await refreshBrowserSession();
        if (!active) return;
        if (session) {
          // Another tab may have signed in as someone else. What this page
          // holds, such as files being sent, belongs to the earlier person.
          const { id, tenant } = await call<Profile>(
            "/me",
            "GET",
            undefined,
            session.accessToken,
          );
          if (!active) return;
          if (profile && (id !== profile.id || tenant !== profile.tenant))
            location.reload();
          else setCredentials(session);
        } else {
          setCredentials(undefined);
          setProfile(undefined);
          setCookieSession(false);
          setNotice("Sua sessão terminou. Entre novamente.");
        }
      } catch {
        if (active) timer = setTimeout(() => void renew(), 15000);
      }
    }
    timer = setTimeout(
      () => void renew(),
      Math.max(1, credentials.expiresIn - 60) * 1000,
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [cookieSession, credentials, profile]);

  // Without the cookie the access ends by itself. It is renewed only while a
  // file is being sent, and the server still applies its own limits.
  const sending = useSending();
  const renewing = useRef(false);
  useEffect(() => {
    const { refreshToken, endsAt = 0 } = credentials ?? {};
    // An access that already ended is not brought back by choosing a file.
    if (cookieSession || !sending || !refreshToken || Date.now() >= endsAt)
      return;
    let active = true;
    let timer: ReturnType<typeof setTimeout>;
    async function renew() {
      let again = renewing.current;
      if (!again) {
        renewing.current = true;
        try {
          const session = await refreshBrowserSession(refreshToken);
          // The earlier access no longer works, even if the sending has ended.
          if (session)
            setCredentials((current) =>
              current?.sessionId === session.sessionId
                ? timed(session)
                : current,
            );
        } catch {
          again = true;
        } finally {
          renewing.current = false;
        }
      }
      if (active && again) timer = setTimeout(() => void renew(), 15000);
    }
    timer = setTimeout(
      () => void renew(),
      Math.max(0, endsAt - Date.now() - 120000),
    );
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [cookieSession, credentials, sending]);

  useEffect(() => {
    const params = new URLSearchParams(location.hash.slice(1));
    const proof = params.get("sso");
    if (!proof && !params.has("ssoError")) return;
    history.replaceState(null, "", location.pathname + location.search);
    if (!proof) {
      setMessage("Não foi possível verificar o login federado.");
      return;
    }
    void run(async () => {
      const result = await federationRequest<Login>("/sso/redeem", "POST", {
        proof,
      });
      if ("challenge" in result) setChallenge(result.challenge);
      else await load(result);
    });
  }, []);

  function leaveInvitation() {
    history.replaceState(null, "", location.pathname + location.search);
    setInvitation("");
  }

  async function signIn(fields: Record<string, unknown>) {
    const result = await call<Login>(
      "/sessions",
      "POST",
      fields,
      undefined,
      localAuth,
    );
    setCookieSession(localAuth);
    if ("challenge" in result) setChallenge(result.challenge);
    else await load(result);
  }

  function login(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { keepConnected, ...fields } = Object.fromEntries(
      new FormData(event.currentTarget),
    );
    void run(() =>
      signIn({
        ...fields,
        orgHint: organizationHint,
        keepConnected: localAuth && keepConnected === "on",
      }),
    );
  }

  const moduleTitle = {
    knowledge: "Conhecimento",
    channels: "Canais",
    company: "Administração",
    platform: "Plataforma",
    account: "Minha conta",
    notifications: "Notificações",
  } as const;
  const contextual =
    workspace in modulePanes
      ? (workspace as keyof typeof modulePanes)
      : undefined;
  const panes = contextual
    ? modulePanes[contextual].filter((entry) => {
        if (entry.id === "billing") return profile?.billing;
        if (workspace === "company" && !profile?.ssoAdmin) return false;
        return (
          profile?.ssoAdmin ||
          (workspace === "channels"
            ? entry.id !== "installations"
            : workspace !== "knowledge" ||
              ["sources", "gaps"].includes(entry.id))
        );
      })
    : [];
  const pane =
    selectedPane?.module === workspace ? selectedPane.id : (panes[0]?.id ?? "");
  const choosePane = (id: string) => setSelectedPane({ module: workspace, id });

  const content = (
    <section
      className="km-access"
      id="km-workspace-content"
      tabIndex={-1}
      aria-labelledby={onboarding ? "identity-title" : undefined}
    >
      <h1 id="identity-title" hidden={!onboarding}>
        {onboarding
          ? profile || challenge
            ? "Verificação de acesso"
            : "Entrar"
          : null}
      </h1>
      {message && (
        <p className="km-alert" role="alert">
          {message}
        </p>
      )}
      {busy && <p role="status">Aguarde…</p>}
      {notice && <p role="status">{notice}</p>}
      {!credentials && !challenge && invitation && (
        <AcceptInvitation
          key={invitation}
          proof={invitation}
          terms={provisionTerms}
          busy={busy}
          onAccept={(email, fields) =>
            void run(async () => {
              await call("/invitations/accept", "POST", fields);
              const tenant = invitation.split(".")[0]!;
              leaveInvitation();
              setOrganization(tenant);
              setWorkspace("home");
              await signIn({
                orgHint: tenant,
                email,
                password: fields.password,
                keepConnected: localAuth,
              });
            })
          }
          onDiscard={leaveInvitation}
        />
      )}
      {!credentials && !challenge && !invitation && (
        <form onSubmit={login}>
          <label hidden={hasDefault && !chooseOrganization && !organization}>
            Organização{" "}
            <input
              name="orgHint"
              aria-label="Identificador da organização"
              placeholder="Link ou código de acesso"
              value={organization}
              onChange={(event) => {
                const value = event.currentTarget.value;
                try {
                  const link = new URL(value);
                  setOrganization(
                    link.searchParams.get("organizacao") ?? value,
                  );
                } catch {
                  setOrganization(value);
                }
              }}
              required={!hasDefault}
              autoComplete="off"
            />
          </label>
          <label>
            E-mail{" "}
            <input type="email" name="email" required autoComplete="username" />
          </label>
          <label>
            Senha{" "}
            <input
              type="password"
              name="password"
              required
              autoComplete="current-password"
            />
          </label>
          {localAuth && (
            <label>
              <input type="checkbox" name="keepConnected" defaultChecked />
              Manter conectado
            </label>
          )}
          <button disabled={busy || restorePending}>Entrar</button>
          {hasDefault && !chooseOrganization && !organization && (
            <button
              className="km-secondary"
              type="button"
              onClick={() => setChooseOrganization(true)}
            >
              Usar outra organização
            </button>
          )}
        </form>
      )}
      {!credentials && !challenge && !invitation && (
        <SsoLogin tenant={organizationHint} />
      )}
      {challenge && (
        <form
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () =>
              load(
                await call<Credentials>(
                  "/mfa/challenge",
                  "POST",
                  { challenge, code },
                  undefined,
                  cookieSession,
                ),
              ),
            );
          }}
        >
          <label>
            Código de verificação{" "}
            <input
              required
              value={code}
              onChange={(e) => setCode(e.target.value)}
              autoComplete="one-time-code"
            />
          </label>
          <button disabled={busy}>Confirmar acesso</button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setChallenge(undefined);
              setCode("");
            }}
          >
            Voltar
          </button>
        </form>
      )}
      {profile && credentials && (
        <>
          <div hidden={!onboarding && workspace !== "account"}>
            <p>
              {profile.name} · {profile.email}
            </p>
            <div hidden={!onboarding && pane !== "security"}>
              {profile.mfaRequired && !profile.mfaEnrolled && (
                <p>
                  Sua organização exige autenticação em dois fatores. Configure
                  um aplicativo autenticador para liberar a Wiki e o Chat Web.
                </p>
              )}
              {!profile.mfaEnrolled && !uri && (
                <button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      setUri(
                        (
                          await call<{ uri: string }>(
                            "/mfa/enroll",
                            "POST",
                            {},
                            credentials.accessToken,
                          )
                        ).uri,
                      );
                    })
                  }
                >
                  Configurar autenticação em dois fatores
                </button>
              )}
              {uri && (
                <form
                  onSubmit={(event) => {
                    event.preventDefault();
                    void run(async () => {
                      setCodes(
                        (
                          await call<{ recoveryCodes: string[] }>(
                            "/mfa/confirm",
                            "POST",
                            { code },
                            credentials.accessToken,
                          )
                        ).recoveryCodes,
                      );
                      setUri(undefined);
                      await load(credentials);
                      setNotice(
                        "Verificação ativada. Sua área de trabalho está pronta.",
                      );
                    });
                  }}
                >
                  <TotpSetup uri={uri} />
                  <label>
                    Código de seis dígitos{" "}
                    <input
                      required
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      autoComplete="one-time-code"
                    />
                  </label>
                  <button disabled={busy}>Ativar segundo fator</button>
                </form>
              )}
              {codes.length > 0 && (
                <details>
                  <summary>
                    Códigos de recuperação · guarde em local seguro
                  </summary>
                  <ul>
                    {codes.map((value) => (
                      <li key={value}>{value}</li>
                    ))}
                  </ul>
                </details>
              )}
              {(!profile.mfaRequired || profile.mfaEnrolled) && (
                <button
                  disabled={busy}
                  onClick={() =>
                    void run(async () => {
                      setSessions(
                        await call<Session[]>(
                          "/sessions",
                          "GET",
                          undefined,
                          credentials.accessToken,
                        ),
                      );
                    })
                  }
                >
                  Ver sessões
                </button>
              )}
              {sessions.length > 0 && (
                <ul>
                  {sessions.map((session) => (
                    <li key={session.id}>
                      {new Date(session.created_at).toLocaleString("pt-BR")}
                      {session.id === credentials.sessionId ? (
                        " · atual"
                      ) : (
                        <button
                          disabled={busy}
                          onClick={() =>
                            void run(async () => {
                              await call(
                                `/sessions/${session.id}`,
                                "DELETE",
                                undefined,
                                credentials.accessToken,
                              );
                              setSessions(
                                sessions.filter(
                                  (item) => item.id !== session.id,
                                ),
                              );
                            })
                          }
                        >
                          Revogar
                        </button>
                      )}
                    </li>
                  ))}
                </ul>
              )}
            </div>
            <button
              disabled={busy}
              onClick={() =>
                void run(async () => {
                  const logout = await call<{ url?: string }>(
                    cookieSession ? "/sessions/browser-logout" : "/sso-logout",
                    "POST",
                    {},
                    credentials.accessToken,
                    cookieSession,
                  );
                  setCookieSession(false);
                  setCredentials(undefined);
                  setProfile(undefined);
                  setWorkspace("wiki");
                  setShowSso(false);
                  setUri(undefined);
                  setCodes([]);
                  setSessions([]);
                  setInvitation("");
                  if (logout.url) location.assign(logout.url);
                })
              }
            >
              Sair ou trocar de organização
            </button>
            <div hidden={!onboarding && pane !== "federation"}>
              {(!profile.mfaRequired || profile.mfaEnrolled) && (
                <>
                  <button
                    onClick={() => setShowSso(!showSso)}
                    aria-expanded={showSso}
                  >
                    Gerenciar SSO
                  </button>
                  {showSso && (
                    <SsoSettings
                      tenant={profile.tenant}
                      token={credentials.accessToken}
                      member={profile.id}
                      admin={profile.ssoAdmin}
                    />
                  )}
                </>
              )}
            </div>
            <div hidden={!onboarding && pane !== "profile"}>
              {(!profile.mfaRequired || profile.mfaEnrolled) && (
                <>
                  <button
                    className="km-secondary"
                    onClick={() =>
                      void run(async () => {
                        const link = new URL("/", location.origin);
                        link.searchParams.set("organizacao", profile.tenant);
                        if (!navigator.clipboard) {
                          setNotice(link.href);
                          return;
                        }
                        await navigator.clipboard.writeText(link.href);
                        setNotice("Link da organização copiado.");
                      })
                    }
                  >
                    Copiar link da organização
                  </button>
                </>
              )}
            </div>
          </div>
          {!onboarding && workspace === "platform" && (
            <PlatformAdministration
              request={adminRequest}
              key={credentials.sessionId}
            />
          )}
          {!onboarding && workspace === "home" && (
            <ValueHome
              token={credentials.accessToken}
              name={profile.name}
              admin={profile.ssoAdmin}
              onNavigate={setWorkspace}
              onInvite={() => {
                setSelectedPane({ module: "company", id: "members" });
                setWorkspace("company");
              }}
              onAddKnowledge={() => {
                setAddingKnowledge(true);
                setWorkspace("knowledge");
              }}
              openDocument={(id) => {
                setHomeDocument(id);
                setWorkspace("wiki");
              }}
            />
          )}
          {!onboarding && workspace === "channels" && (
            <>
              {pane === "installations" && profile.ssoAdmin && (
                <OnboardingResources request={adminRequest} mode="channels" />
              )}
              {pane === "links" && (
                <ChannelLinks
                  request={adminRequest}
                  key={credentials.sessionId}
                />
              )}
              {pane === "preferences" && (
                <NotificationPreferences request={adminRequest} />
              )}
            </>
          )}
          {!onboarding && workspace === "knowledge" && pane === "sources" && (
            <Sources
              key={credentials.sessionId}
              token={credentials.accessToken}
              adding={addingKnowledge}
              onWiki={() => setWorkspace("wiki")}
            />
          )}
          {!onboarding && workspace === "knowledge" && pane === "gaps" && (
            <Questions
              key={"gaps" + credentials.sessionId}
              token={credentials.accessToken}
              onOpenDocument={(id) => {
                setHomeDocument(id);
                setWorkspace("wiki");
              }}
              onChat={() => setWorkspace("chat")}
            />
          )}
          {!onboarding &&
            workspace === "knowledge" &&
            pane !== "sources" &&
            pane !== "gaps" &&
            profile.ssoAdmin && (
              <>
                {pane === "overview" ? (
                  <div className="km-value-grid">
                    <section>
                      <h3>Publique conhecimento</h3>
                      <p>
                        A Wiki organiza o conteúdo que pode entrar na pesquisa.
                      </p>
                      <button
                        type="button"
                        onClick={() => setWorkspace("wiki")}
                      >
                        Abrir Wiki
                      </button>
                    </section>
                    <section>
                      <h3>Consulte com referências</h3>
                      <p>
                        Use o Chat para consultar fontes autorizadas e abrir o
                        trecho de referência.
                      </p>
                      <button
                        type="button"
                        onClick={() => setWorkspace("chat")}
                      >
                        Abrir Chat
                      </button>
                    </section>
                  </div>
                ) : pane === "quality" ? (
                  <div className="km-value-grid">
                    <section>
                      <h3>Evidências disponíveis</h3>
                      <p>
                        Consulte os perfis de indexação e os resultados de
                        avaliação. A cobertura consolidada por espaço ainda está
                        indisponível.
                      </p>
                      <button
                        type="button"
                        onClick={() => choosePane("embeddings")}
                      >
                        Ver perfis de indexação
                      </button>
                      <button
                        type="button"
                        onClick={() => choosePane("evaluation")}
                      >
                        Ver avaliações
                      </button>
                    </section>
                  </div>
                ) : [
                    "internal",
                    "external",
                    "index",
                    "models",
                    "evaluation",
                  ].includes(pane) ? (
                  <OnboardingResources
                    key={pane}
                    request={adminRequest}
                    view={pane}
                  />
                ) : pane === "embeddings" ? (
                  <EmbeddingOverview request={adminRequest} />
                ) : (
                  <div className="km-empty">
                    <strong>Indicadores ainda indisponíveis</strong>
                    <p>
                      Use a Wiki e o Chat para revisar os documentos e as
                      perguntas com sua equipe. Esta tela ainda não consolida
                      indicadores analíticos.
                    </p>
                    <button type="button" onClick={() => setWorkspace("wiki")}>
                      Revisar documentação
                    </button>
                  </div>
                )}
              </>
            )}
          {!onboarding &&
            workspace === "account" &&
            profile.ssoAdmin &&
            guideSession === credentials.sessionId && (
              <details>
                <summary>Primeiros passos da empresa</summary>
                <ol>
                  <li>
                    <button onClick={() => setWorkspace("company")}>
                      Convidar colaboradores e revisar permissões
                    </button>
                  </li>
                  <li>
                    <button
                      onClick={() => {
                        setWorkspace("account");
                        setSelectedPane({
                          module: "account",
                          id: "federation",
                        });
                        setShowSso(true);
                      }}
                    >
                      Configurar o provedor de identidade
                    </button>
                  </li>
                  <li>
                    <button onClick={() => setWorkspace("knowledge")}>
                      Configurar fontes e modelos
                    </button>
                  </li>
                  <li>
                    <button onClick={() => setWorkspace("chat")}>
                      Fazer a primeira consulta
                    </button>
                  </li>
                </ol>
              </details>
            )}
          {!onboarding &&
            workspace !== "account" &&
            workspace !== "knowledge" &&
            workspace !== "channels" &&
            workspace !== "home" &&
            workspace !== "platform" &&
            (workspace === "company" && pane === "billing" ? (
              <CompanyBilling
                request={adminRequest}
                key={credentials.sessionId}
              />
            ) : workspace === "company" && profile.ssoAdmin ? (
              <CompanyAdministration
                pane={pane}
                request={adminRequest}
                key={credentials.sessionId}
                onBranding={(brand) =>
                  setBranding({
                    test: branding?.test ?? false,
                    ...brand,
                    session: credentials.sessionId,
                  })
                }
              />
            ) : workspace === "notifications" ? (
              pane === "preferences" ? (
                <NotificationPreferences request={adminRequest} />
              ) : (
                <Notifications
                  key={credentials.sessionId}
                  request={notificationRequest}
                  onQuestions={() => {
                    setSelectedPane({ module: "knowledge", id: "gaps" });
                    setWorkspace("knowledge");
                  }}
                />
              )
            ) : workspace === "chat" ? (
              <ChatWeb
                key={credentials.sessionId}
                token={credentials.accessToken}
                onOpenDocument={(id) => {
                  setHomeDocument(id);
                  setWorkspace("wiki");
                }}
              />
            ) : (
              <Wiki
                key={credentials.sessionId}
                token={credentials.accessToken}
                shelfKey={"km.wiki." + profile.tenant + "." + profile.id}
                {...(homeDocument ? { initialDocument: homeDocument } : {})}
                {...(profile.ssoAdmin
                  ? {
                      onPermissions: () => {
                        setWorkspace("company");
                        setSelectedPane({ module: "company", id: "roles" });
                      },
                    }
                  : {})}
              />
            ))}
        </>
      )}
      {!credentials && !challenge && !invitation && (
        <details>
          <summary>Tenho um convite</summary>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              const value = String(
                new FormData(event.currentTarget).get("proof"),
              ).trim();
              // Accepts the whole link or only its code.
              setInvitation(
                new URLSearchParams(value.split("#")[1] ?? "").get("convite") ??
                  value,
              );
            }}
          >
            <label>
              Link ou código do convite <input name="proof" required />
            </label>
            <button>Abrir convite</button>
          </form>
        </details>
      )}
    </section>
  );

  if (new URLSearchParams(location.search).has("demo"))
    return (
      <>
        <ThemeControl />
        <Demo />
      </>
    );
  return (
    <main className={onboarding ? "km-entry km-entry-v2" : "km-workspace"}>
      {onboarding && (
        <header className="km-header">
          <ThemeControl />
          <Brand />
          <Help initial="Conta e acesso" />
        </header>
      )}
      {!onboarding && profile ? (
        <div className="km-shell km-v2-shell">
          <a className="km-skip" href="#km-workspace-content">
            Ir para o conteúdo
          </a>
          <WorkspaceNavigation
            current={workspace}
            onChange={(module) => {
              setHomeDocument(undefined);
              setAddingKnowledge(false);
              setWorkspace(module);
            }}
            admin={profile.ssoAdmin}
            billing={profile.billing}
            organization={
              branding && branding.session === brandingSession
                ? branding.label
                : "Organização"
            }
            profile={profile.name}
          />
          <StepUp
            token={credentials?.accessToken ?? ""}
            onEnroll={() => {
              setWorkspace("account");
              setSelectedPane(undefined);
            }}
          />
          {branding?.session === brandingSession && branding?.test && (
            <p className="km-test-mode" role="note">
              Empresa de teste
            </p>
          )}
          <StandingNotice request={adminRequest} place={workspace} />
          <div className="km-stage" data-module={workspace} key={workspace}>
            {contextual ? (
              <ModuleLayout
                title={moduleTitle[contextual]}
                items={panes}
                active={pane}
                onChange={choosePane}
              >
                {content}
              </ModuleLayout>
            ) : (
              content
            )}
          </div>
        </div>
      ) : (
        <div className="km-entry-layout">
          <aside className="km-entry-intro" aria-label="Acesso da empresa">
            <h2>
              {profile || challenge
                ? "Proteja seu acesso"
                : "Conhecimento da sua equipe"}
            </h2>
            <p>
              {profile || challenge
                ? "Use o aplicativo autenticador da sua conta. Procure o administrador da empresa se precisar recuperar o acesso."
                : "Use o e-mail de trabalho, o provedor corporativo ou um convite para abrir sua organização."}
            </p>
            {!credentials && !challenge && (
              <a href="?demo">Abrir demonstração</a>
            )}
          </aside>
          <div className="km-entry-card">
            {content}
            {!credentials && !challenge && (
              <PublicTrial request={call} onConfirmed={setOrganization} />
            )}
          </div>
        </div>
      )}
      {onboarding && (
        <footer className="km-footer">
          <a href="/diagnostico">Diagnóstico</a>
        </footer>
      )}
    </main>
  );
}
