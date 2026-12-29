import { Check, Circle, LoaderCircle } from "lucide-react";
import { moment } from "./document-history";

export type Stage = {
  name: "receive" | "check" | "read" | "split" | "meaning";
  done: number;
  total: number | null;
  unit: string;
  startedAt: string;
  finishedAt: string | null;
};

const number = (value: number) => value.toLocaleString("pt-BR");
export function size(bytes: number) {
  const units = ["bytes", "KB", "MB", "GB", "TB"];
  let unit = 0;
  while (bytes >= 1024 && unit < units.length - 1) {
    bytes /= 1024;
    unit++;
  }
  return `${bytes.toLocaleString("pt-BR", { maximumFractionDigits: unit > 1 ? 1 : 0 })} ${units[unit]}`;
}
export const percent = (done: number, total: number) =>
  Math.min(100, Math.floor((100 * done) / Math.max(1, total)));

const plural = (count: number, one: string, many: string) =>
  `${number(count)} ${count === 1 ? one : many}`;

function finished(stage: Stage, unread: number) {
  const { name, done, finishedAt } = stage;
  if (name === "receive") return `Recebido: ${size(done)}`;
  if (name === "check") return "Verificado pelo antivírus";
  if (name === "read")
    return stage.unit === "pages"
      ? `Lido: ${plural(done, "página", "páginas")}${unread ? `, ${number(unread)} sem texto` : ""}`
      : "Lido por inteiro";
  if (name === "split")
    return `Dividido em ${plural(done, "trecho", "trechos")}`;
  return `Disponível na base desde ${moment(finishedAt!)}`;
}

function remaining({ startedAt, done, total }: Stage) {
  const spent = (Date.now() - Date.parse(startedAt)) / 60000;
  // The first moments do not say how fast the rest will be.
  if (!total || spent < 0.5 || done < 20) return "";
  const minutes = Math.ceil((spent * (total - done)) / done);
  return minutes < 60
    ? `, faltam cerca de ${number(minutes)} min`
    : `, faltam cerca de ${number(Math.ceil(minutes / 60))} h`;
}

function ongoing(stage: Stage) {
  const { name, done, total, unit } = stage;
  const part = total ? percent(done, total) + "%" : size(done);
  if (name === "receive") return `Recebendo: ${part}`;
  if (name === "check")
    return total && done >= total
      ? "O antivírus está examinando o arquivo"
      : `Verificando com o antivírus: ${part}`;
  if (name === "read")
    return unit === "pages" && total
      ? `Lendo: página ${number(done)} de ${number(total)}`
      : `Lendo: ${part}`;
  if (name === "split") return "Dividindo em trechos";
  return `Entrando na base: ${part}${remaining(stage)}`;
}

const order = ["receive", "check", "read", "split", "meaning"] as const;
const next: Record<Stage["name"], string> = {
  receive: "Receber",
  check: "Verificar com o antivírus",
  read: "Ler o conteúdo",
  split: "Dividir em trechos",
  meaning: "Entrar na base de conhecimento",
};

// The search already finds the first part of a file while the rest is prepared.
export const partly = (stages: Stage[]) =>
  stages.some(
    ({ name, finishedAt, done }) =>
      name === "meaning" && !finishedAt && done > 0,
  );

export function FileProgress({
  stages,
  unread,
  working,
}: {
  stages: Stage[];
  unread: number;
  working: boolean;
}) {
  const known = new Map(stages.map((stage) => [stage.name, stage]));
  // A file read before this record existed starts from its first known stage.
  const first = order.findIndex((name) => known.has(name));
  return (
    <ol className="km-file-progress">
      {order.slice(Math.max(0, first)).map((name) => {
        const stage = known.get(name);
        const state = stage?.finishedAt
          ? "done"
          : stage && working
            ? "current"
            : "next";
        if (state === "next" && !working) return null;
        return (
          <li key={name} data-state={state}>
            {state === "done" ? (
              <Check size={14} aria-hidden="true" />
            ) : state === "current" ? (
              <LoaderCircle size={14} aria-hidden="true" />
            ) : (
              <Circle size={14} aria-hidden="true" />
            )}
            <span>
              {state === "done"
                ? finished(stage!, unread)
                : state === "current"
                  ? ongoing(stage!)
                  : next[name]}
              {state === "current" &&
                !!stage!.total &&
                stage!.done < stage!.total && (
                  <progress
                    max={stage!.total}
                    value={stage!.done}
                    aria-label={next[name]}
                  />
                )}
            </span>
          </li>
        );
      })}
    </ol>
  );
}
