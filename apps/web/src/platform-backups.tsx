import { useCallback, useEffect, useState, type FormEvent } from "react";
import { PlatformRestores } from "./platform-restores";

type Request = <T>(
  path: string,
  method?: string,
  body?: Record<string, unknown>,
) => Promise<T>;
type Job = {
  id: string;
  state: "queued" | "running" | "done" | "failed";
  stage: string | null;
  done: number;
  total: number;
  problem: string | null;
};
type Schedule = {
  enabled: boolean;
  every: "day" | "week";
  weekday: number;
  at: string;
  zone: string;
  daily: number;
  weekly: number;
  next: string | null;
};
type Overview = {
  schedule: Schedule;
  last_success: string | null;
  service: boolean;
  key: "ready" | "missing";
  location: string | null;
  job: Job | null;
  backups: {
    id: string;
    taken_at: string;
    verified_at: string;
    size_bytes: number;
    duration_ms: number;
    origin: string;
    keep: boolean;
    tested_at: string | null;
    test_problem: string | null;
  }[];
  tests: {
    backup_id: string;
    state: string;
    stage: string | null;
    done: number;
    total: number;
  }[];
};

const stages: Record<string, string> = {
  checking: "Conferindo o espaço em disco",
  database: "Copiando o banco",
  files: "Copiando os arquivos e cifrando",
  verifying: "Abrindo a cópia e conferindo",
};
const problems: Record<string, string> = {
  no_key: "Falta a chave de recuperação. Crie a chave e tente de novo.",
  disk_full:
    "Falta espaço no disco desta máquina. Libere espaço e tente de novo.",
  corrupted:
    "Um arquivo guardado está diferente do registrado, ou a cópia não pôde ser relida. Tente de novo. Se repetir, confira o disco desta máquina e guarde a última cópia boa.",
  missing_file:
    "Um arquivo registrado não está no armazenamento. Confira o disco desta máquina e guarde a última cópia boa.",
  area_down:
    "O banco usado no teste não está respondendo. Execute “make start” nesta máquina.",
  backup_gone: "O arquivo deste backup não está mais na pasta.",
  interrupted: "O serviço parou várias vezes durante a cópia. Tente de novo.",
  unexpected: "A cópia parou no meio. Tente de novo.",
};
const origins: Record<string, string> = {
  manual: "Pela tela",
  command: "Pelo terminal",
  schedule: "Agenda",
  restore: "Segurança, antes de uma volta",
};
const day = (value: string) => new Date(value).toLocaleString("pt-BR");
function size(bytes: number) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let at = 0;
  for (; bytes >= 1024 && at < units.length - 1; at++) bytes /= 1024;
  return (
    bytes.toLocaleString("pt-BR", { maximumFractionDigits: 1 }) +
    " " +
    units[at]
  );
}
const duration = (ms: number) =>
  ms < 60000
    ? Math.max(1, Math.round(ms / 1000)) + " s"
    : Math.round(ms / 60000) + " min";

const testStages: Record<string, string> = {
  opening: "Abrindo a cópia",
  schema: "Montando o banco em uma área separada",
  comparing: "Comparando banco e arquivos",
};
function TestResult({
  backup,
  test,
}: {
  backup: Overview["backups"][number];
  test?: Overview["tests"][number] | undefined;
}) {
  if (test)
    return (
      <p role="status">
        Teste:{" "}
        {test.state === "queued"
          ? "na fila"
          : (testStages[test.stage ?? ""] ?? "Preparando")}
        {test.total > 0 && ` · ${Math.floor((test.done / test.total) * 100)}%`}
      </p>
    );
  if (!backup.tested_at) return null;
  return backup.test_problem ? (
    <p role="alert">
      O teste de {day(backup.tested_at)} falhou.{" "}
      {backup.test_problem === "corrupted" ||
      backup.test_problem === "missing_file"
        ? "Esta cópia não pode ser usada. Faça outro backup agora."
        : (problems[backup.test_problem] ?? "Tente de novo.")}
    </p>
  ) : (
    <p>Testado em {day(backup.tested_at)}: abriu, e banco e arquivos batem.</p>
  );
}

const weekdays = [
  "segunda-feira",
  "terça-feira",
  "quarta-feira",
  "quinta-feira",
  "sexta-feira",
  "sábado",
  "domingo",
];

function ScheduleForm({
  schedule,
  busy,
  save,
}: {
  schedule: Schedule;
  busy: boolean;
  save: (body: Record<string, unknown>) => void;
}) {
  const [every, setEvery] = useState(schedule.every);
  const zones = [
    ...new Set([
      schedule.zone,
      Intl.DateTimeFormat().resolvedOptions().timeZone,
      ...Intl.supportedValuesOf("timeZone"),
    ]),
  ];
  return (
    <form
      aria-label="Agenda de backups"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        save({
          enabled: data.get("enabled") === "on",
          every,
          weekday: Number(data.get("weekday") ?? schedule.weekday),
          at: data.get("at"),
          zone: data.get("zone"),
          daily: Number(data.get("daily")),
          weekly: Number(data.get("weekly")),
        });
      }}
    >
      <label className="km-inline-choice">
        <input
          type="checkbox"
          name="enabled"
          defaultChecked={schedule.enabled}
        />{" "}
        Fazer backup sozinho
      </label>
      <label>
        Frequência{" "}
        <select
          value={every}
          onChange={(event) => setEvery(event.target.value as "day" | "week")}
        >
          <option value="day">Todo dia</option>
          <option value="week">Toda semana</option>
        </select>
      </label>
      {every === "week" && (
        <label>
          Dia{" "}
          <select name="weekday" defaultValue={schedule.weekday}>
            {weekdays.map((name, index) => (
              <option key={name} value={index + 1}>
                {name}
              </option>
            ))}
          </select>
        </label>
      )}
      <label>
        Horário{" "}
        <input type="time" name="at" required defaultValue={schedule.at} />
      </label>
      <label>
        Fuso horário{" "}
        <select name="zone" defaultValue={schedule.zone}>
          {zones.map((zone) => (
            <option key={zone}>{zone}</option>
          ))}
        </select>
      </label>
      <label>
        Cópias diárias{" "}
        <input
          type="number"
          name="daily"
          min={1}
          max={60}
          required
          defaultValue={schedule.daily}
        />
      </label>
      <label>
        Cópias semanais{" "}
        <input
          type="number"
          name="weekly"
          min={0}
          max={52}
          required
          defaultValue={schedule.weekly}
        />
      </label>
      <p>
        Com a agenda ligada, cada backup concluído apaga as cópias que passaram
        desse limite, inclusive as feitas pela tela. A última cópia boa e as
        marcadas com “Manter” nunca são apagadas. Se a máquina estiver desligada
        no horário, um único backup é feito quando ela voltar.
      </p>
      <button disabled={busy}>Salvar agenda</button>
    </form>
  );
}

export function PlatformBackups({ request }: { request: Request }) {
  const [overview, setOverview] = useState<Overview>();
  const [secret, setSecret] = useState("");
  const [problem, setProblem] = useState("");
  const [status, setStatus] = useState("");
  const [busy, setBusy] = useState(false);
  const refresh = useCallback(
    () =>
      request<Overview>("/platform/backups").then(
        (result) => {
          setOverview(result);
          setProblem("");
        },
        (error: Error) => setProblem(error.message),
      ),
    [request],
  );
  useEffect(() => {
    void refresh();
  }, [refresh]);
  const job = overview?.job;
  const working = job?.state === "queued" || job?.state === "running";
  const testing = !!overview?.tests.length;
  useEffect(() => {
    if (!working && !testing) return;
    const until = Date.now() + 480000;
    const timer = setInterval(() => {
      if (Date.now() > until) clearInterval(timer);
      else void refresh();
    }, 2000);
    return () => clearInterval(timer);
  }, [working, testing, refresh]);

  async function act(action: () => Promise<void>) {
    setBusy(true);
    setProblem("");
    setStatus("");
    try {
      await action();
      await refresh();
    } catch (error) {
      setProblem((error as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const createKey = () =>
    act(async () => {
      const { key } = await request<{ key: string }>(
        "/platform/backups/recovery-key",
        "POST",
        {},
      );
      setSecret(key);
    });
  const confirmKey = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const key = String(new FormData(event.currentTarget).get("key"));
    void act(async () => {
      await request("/platform/backups/recovery-key/confirmation", "POST", {
        key,
      });
      setSecret("");
      setStatus("Chave confirmada. Os próximos backups abrem com ela.");
    });
  };
  const start = () =>
    act(async () => {
      await request("/platform/backups", "POST", {});
    });

  const saveSchedule = (body: Record<string, unknown>) =>
    void act(async () => {
      await request("/platform/backups/schedule", "PUT", body);
      setStatus("Agenda salva. Já está valendo.");
    });
  const keep = (backup: string, wanted: boolean) =>
    void act(async () => {
      await request("/platform/backups/" + backup, "PATCH", { keep: wanted });
    });
  const test = (backup: string) =>
    void act(async () => {
      await request(`/platform/backups/${backup}/test`, "POST", {});
    });
  const download = (backup: string) =>
    void act(async () => {
      const { address } = await request<{ address: string }>(
        `/platform/backups/${backup}/download`,
        "POST",
        {},
      );
      const link = document.createElement("a");
      link.href = address;
      link.download = "";
      link.click();
    });

  if (!overview)
    return (
      <section aria-label="Backups">
        <h3>Backups</h3>
        {problem ? (
          <p role="alert">{problem}</p>
        ) : (
          <p>Consultando os backups…</p>
        )}
      </section>
    );
  const percent = job?.total ? Math.floor((job.done / job.total) * 100) : null;
  return (
    <section aria-label="Backups">
      <h3>Backups</h3>
      <p>
        Copia o banco e os arquivos de todas as empresas, com o sistema em uso.
        A cópia é cifrada, e esta tela não mostra o conteúdo de nenhuma empresa.
      </p>
      {!overview.service && (
        <p role="alert">
          O serviço de backup não está respondendo. Execute “make start” nesta
          máquina. O resto do sistema continua funcionando.
        </p>
      )}
      {problem && <p role="alert">{problem}</p>}
      {status && <p role="status">{status}</p>}

      {secret ? (
        <form onSubmit={confirmKey}>
          <p>
            <strong>Guarde esta chave agora, fora desta máquina.</strong> Ela
            aparece uma única vez. Se a máquina se perder, nenhum backup abre
            sem ela, e ninguém consegue recuperá-la.
          </p>
          <label>
            Chave de recuperação{" "}
            <input readOnly value={secret} autoComplete="off" />
          </label>
          <button
            type="button"
            onClick={() =>
              void navigator.clipboard.writeText(secret).then(
                () => setStatus("Chave copiada."),
                () => setProblem("Não foi possível copiar. Selecione o texto."),
              )
            }
          >
            Copiar chave
          </button>
          <label>
            Cole aqui a chave que você guardou{" "}
            <input name="key" required maxLength={100} autoComplete="off" />
          </label>
          <button disabled={busy}>Confirmar que guardei</button>
        </form>
      ) : overview.key === "missing" ? (
        <p>
          Antes do primeiro backup, crie a chave de recuperação.{" "}
          <button
            type="button"
            disabled={busy}
            onClick={() => void createKey()}
          >
            Criar chave de recuperação
          </button>
        </p>
      ) : (
        <button
          type="button"
          disabled={busy || working || !overview.service}
          onClick={() => void start()}
        >
          Fazer backup agora
        </button>
      )}

      {working && (
        <div role="status">
          <p>
            {job.state === "queued"
              ? "Na fila"
              : (stages[job.stage ?? ""] ?? "Preparando")}
            {percent !== null && ` · ${percent}%`}. Você pode fechar esta
            página: o backup continua.
          </p>
          {percent !== null && (
            <progress
              max={100}
              value={percent}
              aria-label="Andamento do backup"
            />
          )}
        </div>
      )}
      {job?.state === "failed" && (
        <p role="alert">
          O último backup falhou e não entrou na lista.{" "}
          {problems[job.problem ?? ""] ?? problems.unexpected}
        </p>
      )}

      <p>
        Último backup com sucesso:{" "}
        {overview.last_success ? day(overview.last_success) : "nenhum"}.{" "}
        {overview.schedule.next
          ? `Próximo: ${new Date(overview.schedule.next).toLocaleString("pt-BR", { timeZone: overview.schedule.zone })} (${overview.schedule.zone}).`
          : "A agenda está desligada."}
      </p>
      {overview.key === "ready" && (
        <details>
          <summary>Agenda e cópias guardadas</summary>
          <ScheduleForm
            key={JSON.stringify({ ...overview.schedule, next: null })}
            schedule={overview.schedule}
            busy={busy}
            save={saveSchedule}
          />
        </details>
      )}

      {overview.backups.length ? (
        <div className="km-table-scroll">
          <table className="km-data-table">
            <thead>
              <tr>
                <th scope="col">Data</th>
                <th scope="col">Tamanho</th>
                <th scope="col">Duração</th>
                <th scope="col">Situação</th>
                <th scope="col">Origem</th>
                <th scope="col">Ações</th>
              </tr>
            </thead>
            <tbody>
              {overview.backups.map((backup) => (
                <tr key={backup.id}>
                  <td>{day(backup.taken_at)}</td>
                  <td>{size(backup.size_bytes)}</td>
                  <td>{duration(backup.duration_ms)}</td>
                  <td>
                    Pronto, conferido em {day(backup.verified_at)}
                    <TestResult
                      backup={backup}
                      test={overview.tests.find(
                        ({ backup_id }) => backup_id === backup.id,
                      )}
                    />
                  </td>
                  <td>{origins[backup.origin] ?? backup.origin}</td>
                  <td>
                    <label className="km-inline-choice">
                      <input
                        type="checkbox"
                        checked={backup.keep}
                        disabled={busy}
                        onChange={(event) =>
                          keep(backup.id, event.target.checked)
                        }
                      />{" "}
                      Manter
                    </label>{" "}
                    <button
                      type="button"
                      disabled={
                        busy ||
                        overview.tests.some(
                          ({ backup_id }) => backup_id === backup.id,
                        )
                      }
                      onClick={() => test(backup.id)}
                    >
                      Testar este backup
                    </button>{" "}
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => download(backup.id)}
                    >
                      Baixar cópia
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p>Nenhum backup ainda.</p>
      )}
      {overview.location && (
        <p>
          Os backups ficam em <code>{overview.location}</code>, nesta máquina.
          Uma cópia só aqui não protege contra a perda do disco: guarde outra em
          outro lugar.
        </p>
      )}
      {overview.key === "ready" && !secret && (
        <details>
          <summary>Trocar a chave de recuperação</summary>
          <p>
            A nova chave vale para os próximos backups. Os anteriores continuam
            abrindo só com a chave antiga: guarde as duas.
          </p>
          <button
            type="button"
            disabled={busy || working}
            onClick={() => void createKey()}
          >
            Criar outra chave
          </button>
        </details>
      )}
      <PlatformRestores request={request} backups={overview.backups} />
    </section>
  );
}
