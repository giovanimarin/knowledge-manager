import { useEffect, useState, type FormEvent } from "react";

type Request = <T>(
  path: string,
  method?: string,
  body?: Record<string, unknown>,
) => Promise<T>;
type Company = { tenant_id: string; name: string; state: string; member_count: string };
type Member = { id: string; name: string; email: string; state: string };
type Role = { id: string; name: string };
type Branding = { label: string; accent: string };
type Event = { id: string; action: string; outcome: string; occurred_at: string };
const failure = "A operação foi recusada. Confirme suas permissões e a autenticação reforçada.";

export function PlatformAdministration({ request }: { request: Request }) {
  const [page, setPage] = useState<Company[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let current = true;
    void request<{ tenants: Company[]; next: string | null }>("/platform/tenants").then(
      (result) => {
        if (!current) return;
        setPage(result.tenants);
        setNext(result.next);
      },
      () => { if (current) setError(failure); },
    );
    return () => { current = false; };
  }, [request]);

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
    } catch {
      setError(failure);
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
      await request("/platform/tenants/" + company.tenant_id + "/lifecycle", "PATCH", { state });
      setPage((rows) => rows.map((row) => row.tenant_id === company.tenant_id ? { ...row, state } : row));
    } catch {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Console da plataforma">
      <h2>Plataforma</h2>
      {error && <p role="alert">{error}</p>}
      <ul>
        {page.map((company) => (
          <li key={company.tenant_id}>
            {company.name} · {company.member_count} ativos · {company.state}{" "}
            {company.state !== "closed" && (
              <button disabled={busy} onClick={() => void lifecycle(company)}>
                {company.state === "active" ? "Suspender" : "Reativar"}
              </button>
            )}
          </li>
        ))}
      </ul>
      {next && <button disabled={busy} onClick={() => void more()}>Ver mais empresas</button>}
    </section>
  );
}

export function CompanyAdministration({ request }: { request: Request }) {
  const [members, setMembers] = useState<Member[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [brand, setBrand] = useState<Branding>();
  const [events, setEvents] = useState<Event[]>([]);
  const [proof, setProof] = useState("");
  const [error, setError] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let current = true;
    void Promise.all([
      request<Member[]>("/members"),
      request<Role[]>("/roles"),
      request<Branding>("/organization/branding"),
    ]).then(
      ([people, permissions, appearance]) => {
        if (!current) return;
        setMembers(people);
        setRoles(permissions);
        setBrand(appearance);
      },
      () => { if (current) setError(failure); },
    );
    return () => { current = false; };
  }, [request]);

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setError("");
    setStatus("");
    try {
      await action();
      setStatus("Alteração concluída.");
    } catch {
      setError(failure);
    } finally {
      setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>, action: (fields: FormData) => Promise<void>) {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void act(() => action(fields));
  }

  return (
    <section aria-label="Administração da empresa">
      <h2>Administração da empresa</h2>
      {error && <p role="alert">{error}</p>}
      {status && <p role="status">{status}</p>}
      <h3>Colaboradores</h3>
      <ul>
        {members.map((member) => (
          <li key={member.id}>{member.name} · {member.email} · {member.state}</li>
        ))}
      </ul>
      <form onSubmit={(event) => submit(event, async (data) => {
        setProof("");
        const result = await request<{ proof: string }>("/members", "POST", {
          name: data.get("name"),
          email: data.get("email"),
        });
        setProof(result.proof);
      })}>
        <label>Nome <input name="name" required maxLength={160} /></label>
        <label>E-mail <input name="email" required type="email" /></label>
        <button disabled={busy}>Gerar convite</button>
      </form>
      {proof && <label>Código de convite, válido por 24 horas <input readOnly value={proof} /></label>}
      <h3>Permissões</h3>
      <form onSubmit={(event) => submit(event, async (data) => {
        await request("/grants", "POST", {
          memberId: data.get("member"),
          roleId: data.get("role"),
          effect: data.get("effect"),
        });
      })}>
        <label>Colaborador <select name="member" required>
          <option value="">Selecione</option>
          {members.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select></label>
        <label>Papel <select name="role" required>
          <option value="">Selecione</option>
          {roles.map((item) => <option value={item.id} key={item.id}>{item.name}</option>)}
        </select></label>
        <label>Efeito <select name="effect"><option value="allow">Permitir</option><option value="deny">Negar</option></select></label>
        <button disabled={busy}>Salvar permissão</button>
      </form>
      <h3>Identidade visual</h3>
      {brand && (
        <form onSubmit={(event) => submit(event, async (data) => {
          const result = await request<Branding>("/organization/branding", "PATCH", {
            label: data.get("label"),
            accent: data.get("accent"),
          });
          setBrand(result);
        })}>
          <label>Nome exibido <input name="label" defaultValue={brand.label} required maxLength={80} /></label>
          <label>Cor <input type="color" name="accent" defaultValue={brand.accent} /></label>
          <p style={{ borderInlineStart: "4px solid " + brand.accent }}>{brand.label}</p>
          <button disabled={busy}>Salvar identidade visual</button>
        </form>
      )}
      <h3>Auditoria</h3>
      <button type="button" disabled={busy} onClick={() => void act(async () => {
        setEvents(await request<Event[]>("/audit-events"));
      })}>Consultar eventos</button>
      <ul>{events.map((event) => <li key={event.id}>
        <time dateTime={event.occurred_at}>{new Date(event.occurred_at).toLocaleString("pt-BR")}</time>
        {" · "}{event.action}{" · "}{event.outcome}
      </li>)}</ul>
    </section>
  );
}
