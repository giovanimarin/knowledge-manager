// Emergency path of make ai-enable and make ai-disable. It records the same
// request as the screen and follows it until the end.
import { setTimeout as pause } from "node:timers/promises";
import { Dependencies, sql } from "@km/foundation";
import { localModels } from "./local-ai.js";

const problems: Record<string, string> = {
  stopped: "O Ollama desta máquina não respondeu. Inicie-o e repita.",
  disconnected: "A ponte com o Ollama está parada. Execute make start.",
  missing: "O modelo de respostas ou o de busca não está nesta máquina.",
  retired: "A administração da empresa desativou este modelo.",
  changed: "A administração da empresa trocou o modelo durante a preparação.",
  refused: "O modelo não respondeu ao teste.",
  evaluation: "O modelo não passou na avaliação e não foi ativado.",
};
type State = {
  tenant_id: string;
  model: string;
  state: string;
  problem: string | null;
};

const [action, tenant = "", chosen = ""] = process.argv.slice(2);
const dependencies = new Dependencies();
const overview = async () =>
  (
    await sql<State>`select * from km.control_local_ai_overview()`.execute(
      dependencies.database,
    )
  ).rows;
const request = async (enabled: boolean, model: string | null) => {
  const { rows } = await sql<{ request: string | null }>`
    select km.control_local_ai(${tenant}::uuid,${enabled},${model}) request`.execute(
    dependencies.database,
  );
  if (enabled && !rows[0]?.request)
    throw new Error("Organização ativa não encontrada ou modelo inválido");
};
try {
  if (action === "status") {
    const { state, models } = await localModels();
    console.log(
      state === "ready"
        ? "Ollama: respondendo. Modelos autorizados: " + models.join(", ")
        : problems[state],
    );
    for (const row of await overview())
      console.log(
        `${row.tenant_id}: ${row.state}, ${row.model}${row.problem ? ". " + (problems[row.problem] ?? "Falha inesperada.") : ""}`,
      );
  } else if (action === "disable") {
    await request(false, null);
    console.log("IA local desligada para " + tenant);
  } else if (action === "enable") {
    await request(true, chosen);
    for (let shown = ""; ;) {
      const row = (await overview()).find((one) => one.tenant_id === tenant);
      if (!row || row.state === "off") throw new Error("Pedido cancelado");
      if (row.state !== shown) console.log("IA local: " + (shown = row.state));
      if (row.state === "on") break;
      if (row.state === "error")
        throw new Error(problems[row.problem ?? ""] ?? "Falha inesperada");
      await pause(1000);
    }
  } else throw new Error("Unknown operation");
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 1;
} finally {
  await dependencies.close();
}
