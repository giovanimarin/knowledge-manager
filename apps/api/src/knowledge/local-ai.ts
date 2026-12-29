// Prepares search by meaning and the answer model of an organization in the
// background, after the operator releases it.
import { randomUUID } from "node:crypto";
import { request } from "node:http";
import { sql, type Dependencies, type TenantTransaction } from "@km/foundation";
import { audit, changeEpoch } from "../identity/sessions.js";
import { whileAuthorized } from "./authorized.js";
import { datasetVersion, runEvaluation } from "./evaluation.js";
import { generateSelection, modelEvidenceMode } from "./model.js";
import { modelDefaults, type ModelProfile } from "./remote-model.js";

const settings = {
  ...modelDefaults,
  maxOutputTokens: 512,
  maxContextBytes: 16384,
  timeoutMs: 120000,
};
const embedding = {
  model: process.env.KM_INGEST_EMBED_MODEL || "bge-m3",
  dimension: Number(process.env.KM_INGEST_EMBED_DIMENSION) || 1024,
};

export type LocalModels = {
  state: "ready" | "stopped" | "disconnected";
  models: string[];
  search: boolean;
};

// Asks the bridge which authorized models this machine has.
export function localModels(
  socketPath = process.env.KM_RAG_MODEL_SOCKET,
): Promise<LocalModels> {
  const absent = (state: LocalModels["state"]): LocalModels => ({
    state,
    models: [],
    search: false,
  });
  if (!socketPath) return Promise.resolve(absent("disconnected"));
  return new Promise((resolve) => {
    const req = request(
      {
        socketPath,
        path: "/km/models",
        signal: AbortSignal.timeout(2500),
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (chunk: string) => {
          data += chunk;
          if (data.length > 16000) res.destroy(new Error("Too large"));
        });
        res.on("error", () => resolve(absent("disconnected")));
        res.on("end", () => {
          if (res.statusCode !== 200)
            return resolve(
              absent(res.statusCode === 503 ? "stopped" : "disconnected"),
            );
          try {
            const { models, search } = JSON.parse(data);
            if (
              !Array.isArray(models) ||
              !models.every((model) => typeof model === "string")
            )
              throw new Error("Invalid list");
            resolve({ state: "ready", models, search: search === true });
          } catch {
            resolve(absent("disconnected"));
          }
        });
      },
    );
    req.on("error", () => resolve(absent("disconnected")));
    req.end();
  });
}

type Problem =
  | "stopped"
  | "disconnected"
  | "missing"
  | "retired"
  | "changed"
  | "refused"
  | "evaluation"
  | "unexpected";
type Work = { model: string; request_id: string };

const pending = async (tx: TenantTransaction) =>
  (
    await sql<Work & { attempts: number }>`
      select model,request_id,attempts from km.local_ai
      where enabled and state in ('preparing','evaluating')`.execute(tx)
  ).rows[0];

async function enableSearch(tx: TenantTransaction, tenant: string) {
  await sql`select pg_advisory_xact_lock(71189004,hashtext(${tenant}))`.execute(
    tx,
  );
  if (!(await pending(tx))) return;
  const { rows } = await sql`select 1 from km.ingest_profiles
    where model=${embedding.model} and dimension=${embedding.dimension}
      and state in ('active','building')`.execute(tx);
  if (rows.length) return;
  await sql`update km.ingest_profiles set state='retired' where state='building'`.execute(
    tx,
  );
  await sql`insert into km.ingest_profiles(tenant_id,version,model,dimension)
    select ${tenant},coalesce(max(version),0)+1,${embedding.model},${embedding.dimension}
    from km.ingest_profiles`.execute(tx);
  await audit(tx, tenant, null, "ingestion.profile.local-ai");
}

// Whether the model answers now, with the evaluation this version asks for.
async function approved(tx: TenantTransaction, model: string) {
  const { rows } = await sql`select from km.knowledge_model_profiles p
    join km.knowledge_evaluation_runs e
      on (e.tenant_id,e.profile_id)=(p.tenant_id,p.id)
    where p.provider='ollama' and p.model=${model} and p.scope='tenant'
      and p.state='active' and e.dataset_version=${datasetVersion}
      and e.approved_at is not null
      and e.metrics->>'evidenceMode'=${modelEvidenceMode} limit 1`.execute(tx);
  return rows.length > 0;
}

// The last decision of the administration about this model, whatever the
// evaluation was at the time.
export async function retiredByAdministration(
  tx: TenantTransaction,
  model: string,
) {
  const { rows } = await sql<{ action: string }>`
    select a.action from km.identity_audit a join km.knowledge_model_profiles p
      on (p.tenant_id,p.id)=(a.tenant_id,a.resource_id)
    where p.provider='ollama' and p.model=${model} and p.scope='tenant'
      and a.outcome='success' and a.action in
        ('knowledge.configuration.retire','knowledge.configuration.activate')
      and exists(select from km.knowledge_evaluation_runs e
        where (e.tenant_id,e.profile_id)=(p.tenant_id,p.id)
          and e.approved_at is not null)
      -- Discarding an old revision says nothing about the one in use.
      and not exists(select from km.knowledge_model_profiles used
        where used.state='active' and used.scope='tenant'
          and used.provider='ollama' and used.model=${model})
    order by a.occurred_at desc limit 1`.execute(tx);
  return rows[0]?.action === "knowledge.configuration.retire";
}

const activeProfile = async (tx: TenantTransaction) =>
  (
    await sql<{ id: string; model: string; provider: string }>`
      select id,model,provider from km.knowledge_model_profiles
      where state='active' and scope='tenant' and scope_key=''`.execute(tx)
  ).rows[0];

const finish = (tx: TenantTransaction, work: Work) =>
  sql`update km.local_ai set state='on',problem=null,changed_at=clock_timestamp()
    where enabled and request_id=${work.request_id}`.execute(tx);

async function enableAnswers(
  tx: TenantTransaction,
  tenant: string,
  work: Work,
): Promise<Problem | null> {
  if (await approved(tx, work.model)) {
    await finish(tx, work);
    return null;
  }
  // An administrator who retired the model keeps that decision.
  if (await retiredByAdministration(tx, work.model)) return "retired";
  const before = (await activeProfile(tx))?.id;
  const profile: ModelProfile = {
    id: randomUUID(),
    model: work.model,
    provider: "ollama",
    endpoint_alias: null,
    credential_ciphertext: null,
    settings,
  };
  const reserveBudget = async () => {};
  const deadline = AbortSignal.timeout(600000);
  // Stops as soon as the operator withdraws the request.
  const current = async () =>
    (await pending(tx))?.request_id === work.request_id;
  const run = await whileAuthorized(current, async (withdrawn) => {
    const cancellation = AbortSignal.any([withdrawn, deadline]);
    const probe = await generateSelection(
      { tx, tenant },
      profile,
      "Pergunta sem nenhum trecho disponível.",
      [],
      null,
      { reserveBudget, cancellation },
    );
    if (probe.disposition !== "abstained") throw new Error("Invented answer");
    await sql`insert into km.knowledge_model_profiles(tenant_id,id,model,provider,settings,state)
      values(${tenant},${profile.id},${work.model},'ollama',${JSON.stringify(settings)}::jsonb,'validated')`.execute(
      tx,
    );
    return runEvaluation({ tx, tenant }, profile, reserveBudget, cancellation);
  });
  if (!run) return "refused";
  if (!run.metrics.passed) return "evaluation";
  await sql`select pg_advisory_xact_lock(71189004,hashtext(${tenant}))`.execute(
    tx,
  );
  // The administration may have decided something during the evaluation.
  if (await retiredByAdministration(tx, work.model)) return "retired";
  if ((await activeProfile(tx))?.id !== before) return "changed";
  if (!(await finish(tx, work)).numAffectedRows) return null;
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
  return null;
}

// One organization at a time in the whole installation: there is one card.
export async function prepareLocalAi(
  dependencies: Dependencies,
  tenant: string,
  models = localModels,
) {
  await dependencies.inTenant(tenant, async (turn) => {
    const { rows } = await sql<{ acquired: boolean }>`
      select pg_try_advisory_xact_lock(71189052) acquired`.execute(turn);
    if (!rows[0]?.acquired) return;
    const work = await pending(turn);
    if (!work) return;
    const report = (state: string, problem: Problem | null = null) =>
      dependencies.inTenant(tenant, (tx) =>
        sql`update km.local_ai set state=${state},problem=${problem},
            attempts=attempts+${state === "preparing" ? 1 : 0},
            changed_at=clock_timestamp()
          where enabled and request_id=${work.request_id}`.execute(tx),
      );
    // A preparation that keeps stopping halfway needs a person.
    if (work.attempts >= 3) return void (await report("error", "unexpected"));
    await report("preparing");
    const available = await models();
    if (available.state !== "ready")
      return void (await report("error", available.state));
    if (!available.search || !available.models.includes(work.model))
      return void (await report("error", "missing"));
    await dependencies.inTenant(tenant, (tx) => enableSearch(tx, tenant));
    await report("evaluating");
    const problem = await dependencies.inTenant(tenant, (tx) =>
      enableAnswers(tx, tenant, work),
    );
    if (problem) await report("error", problem);
  });
}

// After an upgrade the evaluation may be another one. The model answers again
// only after passing it.
async function reviewReleased(dependencies: Dependencies) {
  const { rows } = await sql<{ tenant_id: string; state: string }>`
    select tenant_id,state from km.control_local_ai_overview()`.execute(
    dependencies.database,
  );
  for (const { tenant_id: tenant, state } of rows)
    if (state === "on")
      await dependencies.inTenant(tenant, async (tx) => {
        const model = (
          await sql<{ model: string }>`
            select model from km.local_ai where enabled and state='on'`.execute(
            tx,
          )
        ).rows[0]?.model;
        if (!model) return;
        // The administration may have chosen another model, or none.
        const active = await activeProfile(tx);
        if (active?.provider !== "ollama" || active.model !== model) return;
        if (await approved(tx, model)) return;
        await sql`update km.local_ai set state='preparing',attempts=0,
          changed_at=clock_timestamp() where enabled and state='on'`.execute(
          tx,
        );
      });
}

export function runLocalAi(dependencies: Dependencies) {
  let stopped = false;
  let reviewedOnce = false;
  let timer: NodeJS.Timeout;
  const turn = async () => {
    try {
      if (!reviewedOnce) {
        await reviewReleased(dependencies);
        reviewedOnce = true;
      }
      const { rows } = await sql<{ tenant_id: string }>`
        select tenant_id from km.local_ai_waiting()`.execute(
        dependencies.database,
      );
      for (const { tenant_id } of rows) {
        if (stopped) return;
        await prepareLocalAi(dependencies, tenant_id).catch(() =>
          console.warn(
            JSON.stringify({
              service: "local-ai",
              event: "preparation_failed",
            }),
          ),
        );
      }
    } catch {
      // The database may be restarting. The next turn tries again.
    } finally {
      if (!stopped) timer = setTimeout(() => void turn(), 2000).unref();
    }
  };
  timer = setTimeout(() => void turn(), 1000).unref();
  return () => {
    stopped = true;
    clearTimeout(timer);
  };
}
