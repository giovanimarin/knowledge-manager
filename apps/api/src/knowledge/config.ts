import { datasetVersion } from "./evaluation.js";
import { randomUUID } from "node:crypto";
import { sql } from "@km/foundation";
import { EditorStore } from "../editor/store.js";
import { requirePermission } from "../identity/policy.js";
import { IdentityError, id, input, string } from "../identity/security.js";
import { audit, changeEpoch } from "../identity/sessions.js";
import { localModel } from "./model.js";

export async function activeConfiguration(store: EditorStore) {
  const result = await sql<{
    model: string | null;
    preferences: unknown;
    model_revision: string | null;
    instruction_revision: string | null;
  }>`
    select (select model from km.knowledge_model_profiles where state='active') model,
           (select preferences from km.knowledge_instruction_revisions where state='active') preferences,
           (select id from km.knowledge_model_profiles where state='active') model_revision,
           (select id from km.knowledge_instruction_revisions where state='active') instruction_revision
  `.execute(store.tx);
  return result.rows[0]!;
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
  if (method === "GET" && !action)
    return (
      await sql`select * from ${table} where (${operated}::uuid is null or id=${operated})
      order by created_at desc,id limit 100`.execute(store.tx)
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
    const supplied = input(body.preferences);
    const preferences: Record<string, string> = {};
    for (const key of ["language", "tone", "detail", "format", "glossary"])
      if (supplied[key] !== undefined)
        preferences[key] = string(supplied[key], 300);
    if (Object.keys(preferences).length !== Object.keys(supplied).length)
      throw new IdentityError(400);
    await sql`insert into ${table}(tenant_id,id,preferences) values(${store.tenant},${created},${JSON.stringify(preferences)}::jsonb)`.execute(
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
      const reviewed =
        await sql`select 1 from km.knowledge_evaluation_runs where profile_id=${operated}
        and dataset_version=${datasetVersion} and approved_at is not null limit 1`.execute(
          store.tx,
        );
      if (!reviewed.rows.length) throw new IdentityError(409);
    }
    await sql`update ${table} set state='retired' where state='active'`.execute(
      store.tx,
    );
    await sql`update ${table} set state='active' where id=${operated}`.execute(
      store.tx,
    );
    await changeEpoch(store.tx, store.tenant);
  } else if (!models && action === "restore") {
    const result =
      await sql`insert into ${table}(tenant_id,id,preferences,restored_from)
      select tenant_id,${created},preferences,id from ${table} where id=${operated} returning id`.execute(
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
