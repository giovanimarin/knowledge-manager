// What the two sides of the bills show in the same way.
export type Invoice = {
  id: string;
  number: number;
  period_start: string;
  period_end: string;
  items: { description: string; quantity: number; cents: number }[];
  total_cents: number;
  due_on: string;
  paid_at: string | null;
  payment: "approved" | "declined" | "pending" | null;
};
export const money = (cents: number) =>
  (cents / 100).toLocaleString("pt-BR", { style: "currency", currency: "BRL" });
export const day = (value: string) =>
  new Date(value + "T12:00:00").toLocaleDateString("pt-BR");
export const gigabytes = (bytes: number) =>
  (bytes / 1024 ** 3).toLocaleString("pt-BR", { maximumFractionDigits: 2 }) +
  " GB";

export function TestMode() {
  return (
    <p className="km-test-mode" role="note">
      <strong>Modo de teste, nada é cobrado.</strong>
    </p>
  );
}

const waiting: Record<string, string> = {
  declined: "Pagamento recusado",
  pending: "Pagamento em análise",
};
export const situation = (invoice: Invoice, today: string) =>
  invoice.paid_at
    ? "Paga"
    : (waiting[invoice.payment ?? ""] ??
      (invoice.due_on < today ? "Vencida" : "Em aberto"));

export function InvoiceTable({
  invoices,
  today,
  actions,
}: {
  invoices: Invoice[];
  today: string;
  actions?: (invoice: Invoice) => React.ReactNode;
}) {
  if (!invoices.length) return <p>Nenhuma fatura de teste.</p>;
  return (
    <div className="km-table-scroll">
      <table className="km-data-table">
        <caption>Faturas de teste</caption>
        <thead>
          <tr>
            <th scope="col">Fatura</th>
            <th scope="col">Período</th>
            <th scope="col">Itens</th>
            <th scope="col">Valor</th>
            <th scope="col">Vencimento</th>
            <th scope="col">Situação</th>
            {actions && <th scope="col">Simular</th>}
          </tr>
        </thead>
        <tbody>
          {invoices.map((invoice) => (
            <tr key={invoice.id}>
              <td>{invoice.number}</td>
              <td>
                {day(invoice.period_start)} a {day(invoice.period_end)}
              </td>
              <td>
                {invoice.items.map((item) => (
                  <div key={item.description}>
                    {item.description}, {money(item.cents)}
                  </div>
                ))}
              </td>
              <td>{money(invoice.total_cents)}</td>
              <td>{day(invoice.due_on)}</td>
              <td>{situation(invoice, today)}</td>
              {actions && <td>{!invoice.paid_at && actions(invoice)}</td>}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
