import { size } from "./file-progress";
import { useEffect, useState } from "react";
import {
  day,
  InvoiceTable,
  money,
  situation,
  TestMode,
  type Invoice,
} from "./billing-parts";

type Request = <T>(path: string) => Promise<T>;
type Billing = {
  test: boolean;
  today: string;
  plan: string | null;
  cents: number | null;
  members: number;
  storage: number;
  member_limit: number | null;
  storage_limit: number | null;
  questions: number;
  invoices: Invoice[];
};

export function CompanyBilling({ request }: { request: Request }) {
  const [billing, setBilling] = useState<Billing>();
  const [problem, setProblem] = useState("");
  useEffect(() => {
    let current = true;
    request<Billing>("/organization/billing").then(
      (result) => current && setBilling(result),
      (error: Error) => current && setProblem(error.message),
    );
    return () => {
      current = false;
    };
  }, [request]);
  if (problem) return <p role="alert">{problem}</p>;
  if (!billing) return <p role="status">Carregando o plano…</p>;
  const open = billing.invoices.filter(({ paid_at }) => !paid_at).at(-1);
  return (
    <section aria-label="Plano e faturas">
      <TestMode />
      <dl>
        <dt>Plano</dt>
        <dd>
          {billing.plan ?? "Sem plano comercial"}
          {billing.cents !== null && `, ${money(billing.cents)} por mês`}
        </dd>
        <dt>Pessoas ativas</dt>
        <dd>
          {billing.members}
          {billing.member_limit !== null && ` de ${billing.member_limit}`}
        </dd>
        <dt>Armazenamento</dt>
        <dd>
          {size(billing.storage)}
          {billing.storage_limit !== null &&
            ` de ${size(billing.storage_limit)}`}
        </dd>
        <dt>Perguntas neste mês</dt>
        <dd>{billing.questions.toLocaleString("pt-BR")}</dd>
        <dt>Situação</dt>
        <dd>
          {open
            ? `Fatura ${open.number}: ${situation(open, billing.today).toLowerCase()}, vencimento em ${day(open.due_on)}`
            : "Em dia"}
        </dd>
      </dl>
      {billing.test ? (
        <InvoiceTable invoices={billing.invoices} today={billing.today} />
      ) : (
        <p>Esta empresa não recebe faturas.</p>
      )}
    </section>
  );
}
