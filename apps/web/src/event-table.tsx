import { eventLabel, stateLabel } from "./labels";

export type AuditEvent = {
  id: string;
  action: string;
  outcome?: string;
  actor_id?: string | null;
  occurred_at: string;
};

export function EventTable({
  events,
  people = [],
}: {
  events: AuditEvent[];
  people?: { id: string; name: string }[];
}) {
  return (
    <div className="km-table-scroll">
      <table className="km-data-table">
        <thead>
          <tr>
            <th scope="col">Quando</th>
            <th scope="col">O que aconteceu</th>
            {!!people.length && <th scope="col">Quem</th>}
            <th scope="col">Resultado</th>
          </tr>
        </thead>
        <tbody>
          {events.map((event) => (
            <tr key={event.id}>
              <td>
                <time dateTime={event.occurred_at}>
                  {new Date(event.occurred_at).toLocaleString("pt-BR", {
                    dateStyle: "short",
                    timeStyle: "short",
                  })}
                </time>
              </td>
              <td>{eventLabel(event.action)}</td>
              {!!people.length && (
                <td>
                  {people.find(({ id }) => id === event.actor_id)?.name ??
                    (event.actor_id ? "Outro acesso" : "Sistema")}
                </td>
              )}
              <td>{stateLabel(event.outcome ?? "success")}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
