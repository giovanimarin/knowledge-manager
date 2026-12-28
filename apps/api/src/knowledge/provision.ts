// Run by scripts/local.sh after the operator lists an organization.
// Prepares semantic search and the local answer model without manual steps.
import { randomUUID } from "node:crypto";
import { Dependencies, sql, type TenantTransaction } from "@km/foundation";
import { IdentityError } from "../identity/security.js";
import { audit, changeEpoch } from "../identity/sessions.js";
import { datasetVersion, runEvaluation } from "./evaluation.js";
import { generateSelection, modelEvidenceMode } from "./model.js";
import { modelDefaults, type ModelProfile } from "./remote-model.js";
import { modelAllowed } from "./rollout.js";

export const localSettings = {
  ...modelDefaults,
  maxOutputTokens: 512,
  maxContextBytes: 16384,
  timeoutMs: 120000,
};

async function enableSearch(
  tx: TenantTransaction,
  tenant: string,
  model: string,
  dimension: number,
) {
  await sql`select pg_advisory_xact_lock(71189004,hashtext(${tenant}))`.execute(
    tx,
  );
  const { rows } = await sql`select 1 from km.ingest_profiles
    where model=${model} and dimension=${dimension} and state in ('active','building')`.execute(
    tx,
  );
  if (rows.length) return;
  await sql`update km.ingest_profiles set state='retired' where state='building'`.execute(
    tx,
  );
  await sql`insert into km.ingest_profiles(tenant_id,version,model,dimension)
    select ${tenant},coalesce(max(version),0)+1,${model},${dimension} from km.ingest_profiles`.execute(
    tx,
  );
  await audit(tx, tenant, null, "ingestion.profile.local-ai");
}

async function enableAnswers(
  tx: TenantTransaction,
  tenant: string,
  model: string,
  explicit: boolean,
) {
  const reviewed = await sql<{ state: string }>`
    select p.state from km.knowledge_model_profiles p join km.knowledge_evaluation_runs e
      on (e.tenant_id,e.profile_id)=(p.tenant_id,p.id)
    where p.provider='ollama' and p.model=${model} and p.scope='tenant'
      and e.dataset_version=${datasetVersion} and e.approved_at is not null
      and e.metrics->>'evidenceMode'=${modelEvidenceMode}`.execute(tx);
  if (reviewed.rows.some(({ state }) => state === "active"))
    return console.log("Respostas: " + model + " já está ativo");
  // An administrator who retired the model keeps that decision across restarts.
  if (reviewed.rows.length && !explicit)
    return console.log("Respostas: modelo desativado pela administração");
  const profile: ModelProfile = {
    id: randomUUID(),
    model,
    provider: "ollama",
    endpoint_alias: null,
    credential_ciphertext: null,
    settings: localSettings,
  };
  const budget = async () => {};
  const probe = await generateSelection(
    tenant,
    profile,
    "Pergunta sem nenhum trecho disponível.",
    [],
    null,
    { reserveBudget: budget },
  );
  if (probe.disposition !== "abstained") throw new IdentityError(409);
  await sql`insert into km.knowledge_model_profiles(tenant_id,id,model,provider,settings,state)
    values(${tenant},${profile.id},${model},'ollama',${JSON.stringify(localSettings)}::jsonb,'validated')`.execute(
    tx,
  );
  const run = await runEvaluation({ tx, tenant }, profile, budget);
  console.log("Avaliação do modelo: " + JSON.stringify(run.metrics));
  if (!run.metrics.passed) {
    process.exitCode = 3;
    return console.error("O modelo não passou na avaliação e não foi ativado");
  }
  await sql`select pg_advisory_xact_lock(71189004,hashtext(${tenant}))`.execute(
    tx,
  );
  await sql`update km.knowledge_evaluation_runs set approved_at=now() where id=${run.id}`.execute(
    tx,
  );
  await sql`update km.knowledge_model_profiles set state='retired'
    where state='active' and scope='tenant' and scope_key=''`.execute(tx);
  await sql`update km.knowledge_model_profiles set state='active' where id=${profile.id}`.execute(
    tx,
  );
  await changeEpoch(tx, tenant);
  await audit(tx, tenant, null, "knowledge.local-ai.enabled", "success");
  console.log("Respostas: " + model + " ativo");
}

async function disable(tx: TenantTransaction, tenant: string) {
  await sql`select pg_advisory_xact_lock(71189004,hashtext(${tenant}))`.execute(
    tx,
  );
  await sql`update km.knowledge_model_profiles set state='retired'
    where provider='ollama' and state='active'`.execute(tx);
  // Search returns to the built-in index once every page is processed again.
  const retired = await sql`update km.ingest_profiles set state='retired'
    where state in ('active','building') returning version`.execute(tx);
  if (retired.rows.length)
    await sql`insert into km.ingest_jobs(tenant_id,id,page_id,publication_id,kind)
      select tenant_id,gen_random_uuid(),page_id,publication_id,'reprocess' from km.ingest_generations`.execute(
      tx,
    );
  await changeEpoch(tx, tenant);
  await audit(tx, tenant, null, "knowledge.local-ai.disabled", "success");
}

const [action, tenant = "", model = "", embedding = "", dimension = ""] =
  process.argv.slice(2);
const dependencies = new Dependencies();
try {
  if (action === "disable")
    await dependencies.inTenant(tenant, (tx) => disable(tx, tenant));
  else if (action === "enable" || action === "start") {
    if (!modelAllowed(tenant)) throw new IdentityError(409);
    // Recorded on its own, whatever the evaluation decides afterwards.
    if (action === "enable")
      await dependencies.inTenant(tenant, (tx) =>
        audit(tx, tenant, null, "knowledge.local-ai.released", "success"),
      );
    await dependencies.inTenant(tenant, (tx) =>
      enableSearch(tx, tenant, embedding, Number(dimension)),
    );
    await dependencies.inTenant(tenant, (tx) =>
      enableAnswers(tx, tenant, model, action === "enable"),
    );
  } else throw new Error("Unknown operation");
} finally {
  await dependencies.close();
}
