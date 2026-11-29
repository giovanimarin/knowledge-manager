import { instructionPreferences, resolveInstructions } from "./instructions.js";
import { datasetVersion } from "./evaluation.js";
import { randomUUID } from "node:crypto";
import { sql } from "@km/foundation";
import { EditorStore } from "../editor/store.js";
import { requirePermission } from "../identity/policy.js";
import { IdentityError, id, string } from "../identity/security.js";
import { audit, changeEpoch } from "../identity/sessions.js";
import { localModel, modelEvidenceMode, modelRolloutAllowed } from "./model.js";

export async function activeConfiguration(
  store: EditorStore,
  space: string | null,
  userPreferences: unknown,
) {
  const result = await sql<{
    model: string | null;
    tenant_preferences: unknown;
    space_preferences: unknown;
    channel_preferences: unknown;
    model_revision: string | null;
    instruction_revision: string | null;
  }>`
    select (select p.model from km.knowledge_model_profiles p where ${modelRolloutAllowed} and p.state='active' and exists (select from km.knowledge_evaluation_runs e where (e.tenant_id,e.profile_id)=(p.tenant_id,p.id) and e.dataset_version=${datasetVersion} and e.metrics->>'evidenceMode'=${modelEvidenceMode} and e.approved_at is not null)) model,
           (select preferences from km.knowledge_instruction_revisions where state='active' and scope='tenant') tenant_preferences,
           (select preferences from km.knowledge_instruction_revisions where state='active' and scope='space' and scope_key=${space}) space_preferences,
           (select preferences from km.knowledge_instruction_revisions where state='active' and scope='channel' and scope_key='web') channel_preferences,
           (select id from km.knowledge_model_profiles where state='active') model_revision,
           (select string_agg(id::text,',' order by scope) from km.knowledge_instruction_revisions where state='active' and (scope='tenant' or (scope='space' and scope_key=${space}) or (scope='channel' and scope_key='web'))) instruction_revision
  `.execute(store.tx);
  const {
    tenant_preferences,
    space_preferences,
    channel_preferences,
    ...config
  } = result.rows[0]!;
  return {
    ...config,
    preferences: resolveInstructions(
      tenant_preferences,
      space_preferences,
      channel_preferences,
      userPreferences,
    ),
  };
}

export async function configureKnowledge(
  store: EditorStore,
  method: string,
  path: string,
  body: Record<string, unknown>,
) {
  const route =
    /^\/v1\/(provider-profiles|instruction-revisions)(?:\/([^/]+)(?:\/(connection-tests|activate|restore))?)?$/.exec(
      path,
    );
  if (!route) throw new IdentityError(404);
  const actor = await requirePermission(
    store.tx,
    store.tenant,
    store.actor,
    "knowledge.govern",
    method !== "GET",
  );
  const models = route[1] === "provider-profiles";
  const table = sql.table(
    models
      ? "km.knowledge_model_profiles"
      : "km.knowledge_instruction_revisions",
  );
  const operated = route[2] ? id(route[2]) : null;
  const action = route[3];
  if (operated && !models) {
    const revision = (
      await sql<{
        scope: string;
        scope_key: string;
      }>`select scope,scope_key from ${table} where id=${operated}`.execute(
        store.tx,
      )
    ).rows[0];
    if (
      !revision ||
      (revision.scope === "space" &&
        !(await store.can("knowledge.govern", revision.scope_key)))
    )
      throw new IdentityError(404);
  }
  if (method === "GET" && !action)
    return (
      await sql`select * from ${table} where (${operated}::uuid is null or id=${operated})
      ${models || operated ? sql` ` : sql`and scope <> 'space'`} order by created_at desc,id limit 100`.execute(
        store.tx,
      )
    ).rows;
  if (method !== "POST") throw new IdentityError(404);
  await store.lock();
  const created = randomUUID();
  let target = operated;
  if (!operated && models) {
    const model = string(body.model, 150);
    if (!/^[a-zA-Z0-9_.:-]+$/.test(model)) throw new IdentityError(400);
    await sql`insert into ${table}(tenant_id,id,model) values(${store.tenant},${created},${model})`.execute(
      store.tx,
    );
    target = created;
  } else if (!operated && !models) {
    const preferences = instructionPreferences(body.preferences);
    const scope = body.scope ?? "tenant";
    if (scope !== "tenant" && scope !== "space" && scope !== "channel")
      throw new IdentityError(400);
    const scopeKey =
      scope === "space" ? id(body.scopeId) : scope === "channel" ? "web" : "";
    if (scope === "space") {
      const visible =
        await sql`select 1 from km.wiki_spaces where id=${scopeKey} and deleted_batch is null`.execute(
          store.tx,
        );
      if (
        !visible.rows.length ||
        !(await store.can("knowledge.govern", scopeKey))
      )
        throw new IdentityError(404);
    }
    await sql`insert into ${table}(tenant_id,id,preferences,scope,scope_key) values(${store.tenant},${created},${JSON.stringify(preferences)}::jsonb,${scope},${scopeKey})`.execute(
      store.tx,
    );
    target = created;
  } else if (models && action === "connection-tests") {
    const result = await sql<{
      model: string;
    }>`select model from ${table} where id=${operated} and state='draft'`.execute(
      store.tx,
    );
    const profile = result.rows[0];
    if (!profile) throw new IdentityError(404);
    const probe = await localModel(
      "Question intentionally has no authorized evidence.",
      [],
      profile.model,
      null,
    );
    if (probe.disposition !== "abstained" || probe.indices.length)
      throw new IdentityError(409);
    await sql`update ${table} set state='validated' where id=${operated}`.execute(
      store.tx,
    );
  } else if (action === "activate") {
    const state = models ? "validated" : "draft";
    const eligible =
      await sql`select 1 from ${table} where id=${operated} and state=${state}`.execute(
        store.tx,
      );
    if (!eligible.rows.length) throw new IdentityError(409);
    if (models) {
      if (!modelRolloutAllowed) throw new IdentityError(409);
      const reviewed =
        await sql`select 1 from km.knowledge_evaluation_runs where profile_id=${operated}
        and dataset_version=${datasetVersion} and metrics->>'evidenceMode'=${modelEvidenceMode} and approved_at is not null limit 1`.execute(
          store.tx,
        );
      if (!reviewed.rows.length) throw new IdentityError(409);
    }
    await sql`update ${table} set state='retired' where state='active' ${models ? sql` ` : sql`and (scope,scope_key)=(select scope,scope_key from ${table} where id=${operated})`}`.execute(
      store.tx,
    );
    await sql`update ${table} set state='active' where id=${operated}`.execute(
      store.tx,
    );
    await changeEpoch(store.tx, store.tenant);
  } else if (!models && action === "restore") {
    const result =
      await sql`insert into ${table}(tenant_id,id,preferences,restored_from,scope,scope_key)
      select tenant_id,${created},preferences,id,scope,scope_key from ${table} where id=${operated} returning id`.execute(
        store.tx,
      );
    if (!result.rows.length) throw new IdentityError(404);
    target = created;
  } else throw new IdentityError(404);
  await audit(
    store.tx,
    store.tenant,
    actor.id,
    "knowledge.configuration." + (action ?? "create"),
    "success",
    null,
  );
  return (
    await sql`select * from ${table} where id=${target}`.execute(store.tx)
  ).rows[0];
}
