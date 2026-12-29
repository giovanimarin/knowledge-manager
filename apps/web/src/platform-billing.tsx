import { useCallback, useState, type FormEvent } from "react";
import {
  day,
  gigabytes,
  InvoiceTable,
  money,
  TestMode,
  type Invoice,
} from "./billing-parts";

type Request = <T>(
  path: string,
  method?: string,
  body?: Record<string, unknown>,
) => Promise<T>;
export type Plan = {
  id: string;
  name: string;
  member_limit: number;
  storage_bytes: number;
  prices: { starts_on: string; cents: number }[];
};
type Company = {
  id: string;
  name: string;
  test: boolean;
  plan_id: string | null;
  today: string;
  invoices: Invoice[] | null;
};
export type BillingOverview = { plans: Plan[]; companies: Company[] };
type Excess = {
  changed: boolean;
  members: number;
  member_limit: number;
  storage: number;
  storage_limit: number;
};

const today = () =>
  new Intl.DateTimeFormat("sv-SE", { timeZone: "America/Sao_Paulo" }).format();
const after = (start: string, days: number) => {
  const date = new Date(start + "T12:00:00Z");
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
};
const present = ({ prices }: Plan) =>
  prices.find(({ starts_on }) => starts_on <= today()) ?? prices.at(-1)!;

export function PlatformBilling({
  request,
  overview,
  refresh,
}: {
  request: Request;
  overview: BillingOverview | undefined;
  refresh: () => Promise<void>;
}) {
  const [editing, setEditing] = useState<Plan | "new">();
  // The same attempt keeps its key, so a repeated click makes one thing only.
  const [key, setKey] = useState(() => crypto.randomUUID());
  const [chosen, setChosen] = useState("");
  const [excess, setExcess] = useState<{ plan: string; result: Excess }>();
  const [problem, setProblem] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);

  const act = useCallback(
    async (action: () => Promise<string | undefined>) => {
      setBusy(true);
      setProblem("");
      setStatus("");
      try {
        const done = await action();
        await refresh();
        setKey(crypto.randomUUID());
        if (done) setStatus(done);
      } catch (error) {
        setProblem((error as Error).message);
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );
  const savePlan = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const fields = new FormData(event.currentTarget);
    void act(async () => {
      await request(
        "/platform/billing/plans/" +
          (editing === "new" ? key : (editing as Plan).id),
        "PUT",
        {
          name: String(fields.get("name")).trim(),
          memberLimit: Number(fields.get("members")),
          storageBytes: Math.round(Number(fields.get("storage")) * 1024 ** 3),
          cents: Math.round(Number(fields.get("price")) * 100),
          startsOn: fields.get("starts") ?? today(),
        },
      );
      setEditing(undefined);
      return "Plano salvo.";
    });
  };
  const company =
    overview?.companies.find(({ id }) => id === chosen) ??
    overview?.companies[0];
  const subscribe = (plan: string, confirmed: boolean) =>
    act(async () => {
      const result = await request<Excess>(
        `/platform/tenants/${company!.id}/plan`,
        "PUT",
        { plan, confirmed },
      );
      setExcess(result.changed ? undefined : { plan, result });
      return result.changed ? "Plano da empresa trocado." : undefined;
    });
  const pay = (invoice: Invoice, answer: string, done: string) => (
    <button
      type="button"
      disabled={busy}
      onClick={() =>
        void act(async () => {
          await request(
            `/platform/tenants/${company!.id}/invoices/${invoice.id}/payments`,
            "POST",
            { request: key, answer },
          );
          return `Fatura ${invoice.number}: pagamento ${done.toLowerCase()}.`;
        })
      }
    >
      {done}
    </button>
  );
  const draft = editing === "new" ? undefined : editing;

  return (
    <details>
      <summary>Planos e faturas de teste</summary>
      <section aria-label="Planos e faturas">
        <TestMode />
        {problem && <p role="alert">{problem}</p>}
        {status && <p role="status">{status}</p>}
        <h4>Planos</h4>
        {overview?.plans.length ? (
          <div className="km-table-scroll">
            <table className="km-data-table">
              <caption>Planos</caption>
              <thead>
                <tr>
                  <th scope="col">Plano</th>
                  <th scope="col">Preço por mês</th>
                  <th scope="col">Pessoas</th>
                  <th scope="col">Armazenamento</th>
                  <th scope="col">Ações</th>
                </tr>
              </thead>
              <tbody>
                {overview.plans.map((plan) => (
                  <tr key={plan.id}>
                    <td>{plan.name}</td>
                    <td>
                      {money(present(plan).cents)}
                      {plan.prices
                        .filter(({ starts_on }) => starts_on > today())
                        .map(({ starts_on, cents }) => (
                          <div key={starts_on}>
                            {money(cents)} a partir de {day(starts_on)}
                          </div>
                        ))}
                    </td>
                    <td>{plan.member_limit}</td>
                    <td>{gigabytes(plan.storage_bytes)}</td>
                    <td>
                      <button type="button" onClick={() => setEditing(plan)}>
                        Editar
                      </button>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <p>Nenhum plano criado. Crie o primeiro com um preço de exemplo.</p>
        )}
        {editing ? (
          <form aria-label="Plano" key={draft?.id ?? "new"} onSubmit={savePlan}>
            <label>
              Nome{" "}
              <input
                name="name"
                required
                maxLength={80}
                defaultValue={draft?.name}
              />
            </label>
            <label>
              Preço por mês, em reais{" "}
              <input
                name="price"
                type="number"
                min={0.01}
                max={1000000}
                step={0.01}
                required
                defaultValue={draft && present(draft).cents / 100}
              />
            </label>
            {draft && (
              <label>
                O preço vale a partir de{" "}
                <input
                  name="starts"
                  type="date"
                  min={today()}
                  required
                  defaultValue={today()}
                />
              </label>
            )}
            <label>
              Limite de pessoas{" "}
              <input
                name="members"
                type="number"
                min={1}
                max={10000}
                required
                defaultValue={draft?.member_limit}
              />
            </label>
            <label>
              Armazenamento em GB{" "}
              <input
                name="storage"
                type="number"
                min={0.01}
                max={100}
                step={0.01}
                required
                defaultValue={
                  draft && Number((draft.storage_bytes / 1024 ** 3).toFixed(2))
                }
              />
            </label>
            {draft && (
              <p>
                Faturas já emitidas não mudam. Os limites novos valem para a
                empresa que entrar no plano depois de salvar.
              </p>
            )}
            <div>
              {" "}
              <button disabled={busy}>Salvar plano</button>{" "}
              <button type="button" onClick={() => setEditing(undefined)}>
                Cancelar
              </button>
            </div>
          </form>
        ) : (
          <button type="button" onClick={() => setEditing("new")}>
            Criar plano
          </button>
        )}
        {company && !!overview?.plans.length && (
          <>
            <h4>Empresa</h4>
            <label>
              Empresa{" "}
              <select
                value={company.id}
                onChange={(event) => {
                  setChosen(event.target.value);
                  setExcess(undefined);
                }}
              >
                {overview.companies.map(({ id, name, test }) => (
                  <option key={id} value={id}>
                    {name}
                    {test ? " (empresa de teste)" : ""}
                  </option>
                ))}
              </select>
            </label>
            <form
              aria-label="Plano da empresa"
              key={company.id + company.plan_id}
              onSubmit={(event) => {
                event.preventDefault();
                void subscribe(
                  String(new FormData(event.currentTarget).get("plan")),
                  false,
                );
              }}
            >
              <label>
                Plano da empresa{" "}
                <select
                  name="plan"
                  required
                  defaultValue={company.plan_id ?? ""}
                  onChange={() => setExcess(undefined)}
                >
                  <option value="" disabled>
                    Sem plano comercial
                  </option>
                  {overview.plans.map(({ id, name }) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
              </label>
              <button disabled={busy}>Trocar plano</button>
            </form>
            {excess && (
              <div role="alert">
                <p>
                  O uso atual passa do limite deste plano:{" "}
                  {excess.result.members} pessoas de{" "}
                  {excess.result.member_limit} e{" "}
                  {gigabytes(excess.result.storage)} de{" "}
                  {gigabytes(excess.result.storage_limit)}. Ninguém sai e nada é
                  apagado, mas a empresa não poderá convidar pessoas ou enviar
                  arquivos até voltar ao limite.
                </p>
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void subscribe(excess.plan, true)}
                >
                  Trocar mesmo assim
                </button>{" "}
                <button type="button" onClick={() => setExcess(undefined)}>
                  Manter o plano atual
                </button>
              </div>
            )}
            {company.test ? (
              <>
                {company.plan_id && (
                  <form
                    aria-label="Gerar fatura"
                    onSubmit={(event) => {
                      event.preventDefault();
                      const dueOn = new FormData(event.currentTarget).get(
                        "due",
                      );
                      void act(async () => {
                        await request(
                          `/platform/tenants/${company.id}/invoices`,
                          "POST",
                          { request: key, dueOn },
                        );
                        return "Fatura de teste gerada.";
                      });
                    }}
                  >
                    <label>
                      Vencimento{" "}
                      <input
                        name="due"
                        type="date"
                        required
                        min={company.today}
                        defaultValue={after(company.today, 7)}
                        key={company.today}
                      />
                    </label>
                    <button disabled={busy}>Gerar fatura de teste</button>
                  </form>
                )}
                <InvoiceTable
                  invoices={company.invoices ?? []}
                  today={company.today}
                  actions={(invoice) => (
                    <>
                      {pay(invoice, "approved", "Aprovado")}{" "}
                      {pay(invoice, "declined", "Recusado")}{" "}
                      {invoice.payment !== "pending" &&
                        pay(invoice, "pending", "Pendente")}
                    </>
                  )}
                />
              </>
            ) : (
              <p>
                Só uma empresa de teste recebe faturas. A marca é escolhida ao
                criar a empresa e não muda depois.
              </p>
            )}
          </>
        )}
      </section>
    </details>
  );
}
