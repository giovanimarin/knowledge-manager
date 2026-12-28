import { reserveGenerationSlot, type ReserveBudget } from "./admission.js";
import { createHash, randomUUID } from "node:crypto";
import { sql, synthetic } from "@km/foundation";
import { EditorStore } from "../editor/store.js";
import { requirePermission } from "../identity/policy.js";
import {
  IdentityError,
  id,
  input,
  seal,
  string,
  unseal,
} from "../identity/security.js";
import { audit, changeEpoch } from "../identity/sessions.js";
import { instructionPreferences, resolveInstructions } from "./instructions.js";
import { datasetVersion } from "./evaluation.js";
import {
  credentialPurpose,
  generateSelection,
  modelEvidenceMode,
} from "./model.js";
import { administeredModel } from "./authorized.js";
import { modelAllowed } from "./rollout.js";
import {
  modelDefaults,
  providers,
  validateEndpoint,
  type ModelProfile,
  type ModelSettings,
  type Provider,
} from "./remote-model.js";

type Scope = { scope: "tenant" | "space" | "channel"; scope_key: string };
type ProfileRow = ModelProfile &
  Scope & { state: string; tested_at?: Date | null };
const modelProjection = sql`id,model,provider,endpoint_alias,credential_fingerprint,settings,scope,scope_key,state,restored_from,created_at`;

// Outside the disposable lab only local models are eligible.
const localOnly = sql`(${synthetic} or provider='ollama')`;

function modelEligibility(space: string | null) {
  const matching = sql`(scope='tenant' or (scope='space' and scope_key=${space}) or (scope='channel' and scope_key='web'))`;
  const activeScope = sql`select scope from km.knowledge_model_profiles where state='active' and ${matching}
    order by case scope when 'space' then 0 when 'channel' then 1 else 2 end limit 1`;
  const approved = sql`exists (select from km.knowledge_evaluation_runs e
    where (e.tenant_id,e.profile_id)=(p.tenant_id,p.id) and e.dataset_version=${datasetVersion}
    and e.metrics->>'evidenceMode'=${modelEvidenceMode} and e.approved_at is not null)`;
  return { matching, activeScope, approved };
}

export async function selectableModels(
  store: EditorStore,
  space: string | null,
) {
  if (!modelAllowed(store.tenant)) return [];
  const { matching, activeScope, approved } = modelEligibility(space);
  return (
    await sql`select p.id,p.model,p.provider,(p.state='active' and p.provider='ollama' and p.settings->>'allowGeneralComplement'='true') as allows_general
    from km.knowledge_model_profiles p where ${matching} and ${localOnly} and p.scope=(${activeScope})
    and (p.state='active' or (p.state='validated' and p.settings->>'allowOverride'='true'))
    and ${approved} order by (p.state='active') desc,p.created_at desc,p.id limit 30`.execute(
      store.tx,
    )
  ).rows;
}

export async function activeConfiguration(
  store: EditorStore,
  space: string | null,
  userPreferences: unknown,
  requestedRevision: string | null = null,
  webChat = false,
) {
  const { matching, activeScope, approved } = modelEligibility(space);
  const model = (
    await sql<ModelProfile>`select id,model,provider,endpoint_alias,credential_ciphertext,settings
      from km.knowledge_model_profiles p
      where ${modelAllowed(store.tenant, "ollama", webChat)} and ${localOnly} and ${matching} and
        ((${requestedRevision}::uuid is null and state='active') or
         (id=${requestedRevision} and scope=(${activeScope}) and
            (state='active' or (state='validated' and settings->>'allowOverride'='true'))))
        and ${approved}
      order by case scope when 'space' then 0 when 'channel' then 1 else 2 end limit 1`.execute(
      store.tx,
    )
  ).rows[0];
  if (requestedRevision && requestedRevision !== model?.id)
    throw new IdentityError(404);
  const { rows } = await sql<{
    id: string;
    scope: Scope["scope"];
    preferences: unknown;
  }>`
      select id,scope,preferences from km.knowledge_instruction_revisions where state='active' and ${matching} order by scope`.execute(
    store.tx,
  );
  return {
    model,
    model_revision: model?.id ?? null,
    instruction_revision: rows.map((row) => row.id).join(","),
    preferences: resolveInstructions(
      rows.find((row) => row.scope === "tenant")?.preferences,
      rows.find((row) => row.scope === "space")?.preferences,
      rows.find((row) => row.scope === "channel")?.preferences,
      userPreferences,
    ),
  };
}

function settingsFrom(value: unknown, previous?: Partial<ModelSettings>) {
  const settings = {
    ...modelDefaults,
    ...previous,
    ...(value === undefined ? {} : input(value)),
  };
  if (
    Object.keys(settings).some((key) => !Object.hasOwn(modelDefaults, key)) ||
    !Number.isInteger(settings.maxOutputTokens) ||
    settings.maxOutputTokens < 32 ||
    settings.maxOutputTokens > 512 ||
    typeof settings.temperature !== "number" ||
    !Number.isFinite(settings.temperature) ||
    settings.temperature < 0 ||
    settings.temperature > 1 ||
    !Number.isInteger(settings.dailyBudgetUnits) ||
    settings.dailyBudgetUnits < 2048 ||
    settings.dailyBudgetUnits > 100_000_000 ||
    !Number.isInteger(settings.maxContextBytes) ||
    settings.maxContextBytes < 2048 ||
    settings.maxContextBytes > 16384 ||
    typeof settings.allowExtractiveFallback !== "boolean" ||
    typeof settings.allowGeneralComplement !== "boolean" ||
    typeof settings.allowOverride !== "boolean" ||
    !Number.isInteger(settings.timeoutMs) ||
    settings.timeoutMs < 500 ||
    settings.timeoutMs > 180000 ||
    !Array.isArray(settings.allowedClassifications) ||
    !settings.allowedClassifications.every((item) =>
      ["public", "internal", "confidential"].includes(item),
    ) ||
    settings.allowedClassifications.length > 3
  )
    throw new IdentityError(400);
  return settings;
}

async function profileFrom(
  store: EditorStore,
  key: string,
  body: Record<string, unknown>,
  previous?: ProfileRow,
) {
  const model = string(body.model ?? previous?.model, 150);
  if (!/^[a-zA-Z0-9_.:/-]+$/.test(model) || model === "." || model === "..")
    throw new IdentityError(400);
  const provider = (body.provider ??
    previous?.provider ??
    "ollama") as Provider;
  if (!providers.includes(provider)) throw new IdentityError(400);
  const endpoint =
    body.endpointAlias === undefined
      ? (previous?.endpoint_alias ?? null)
      : body.endpointAlias === null
        ? null
        : string(body.endpointAlias, 100);
  const settings = settingsFrom(body.settings, previous?.settings);
  const purpose = credentialPurpose(store.tenant, key);
  const prior = previous?.credential_ciphertext;
  let ciphertext = null;
  if (provider === "ollama") {
    if (body.credential !== undefined && body.credential !== null)
      throw new IdentityError(400);
  } else if (body.credential !== undefined && body.credential !== null) {
    const credential = string(body.credential, 8192);
    if (/[^\x21-\x7e]/.test(credential)) throw new IdentityError(400);
    ciphertext = await seal(credential, purpose);
  } else if (
    body.credential !== null &&
    prior &&
    previous.provider === provider &&
    previous.endpoint_alias === endpoint
  ) {
    ciphertext =
      key === previous.id
        ? prior
        : await seal(
            await unseal(prior, credentialPurpose(store.tenant, previous.id)),
            purpose,
          );
  }
  const profile: ModelProfile = {
    id: key,
    model,
    provider,
    endpoint_alias: endpoint,
    settings,
    credential_ciphertext: ciphertext,
  };
  validateEndpoint(profile);
  return {
    ...profile,
    fingerprint: ciphertext
      ? createHash("sha256").update(ciphertext).digest("hex").slice(0, 16)
      : null,
  };
}

async function requireScope(store: EditorStore, revision: Scope) {
  if (revision.scope !== "space") return;
  const rows =
    await sql`select 1 from km.wiki_spaces where id=${revision.scope_key} and deleted_batch is null`.execute(
      store.tx,
    );
  if (
    !rows.rows.length ||
    !(await store.can("knowledge.govern", revision.scope_key))
  )
    throw new IdentityError(404);
}

function suppliedScope(body: Record<string, unknown>): Scope {
  const scope = body.scope ?? "tenant";
  if (scope !== "tenant" && scope !== "space" && scope !== "channel")
    throw new IdentityError(400);
  const key =
    scope === "space" ? id(body.scopeId) : scope === "channel" ? "web" : "";
  if (
    scope === "channel" &&
    body.scopeId !== undefined &&
    body.scopeId !== "web"
  )
    throw new IdentityError(400);
  return { scope, scope_key: key };
}

export async function configureKnowledge(
  store: EditorStore,
  method: string,
  path: string,
  body: Record<string, unknown>,
  reserveBudget: ReserveBudget,
  stillAuthenticated: () => Promise<boolean>,
  query = new URLSearchParams(),
) {
  const route =
    /^\/v1\/(provider-profiles|instruction-revisions)(?:\/([^/]+)(?:\/(connection-tests|tests|activate|restore))?)?$/.exec(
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
  const projection = models ? modelProjection : sql`*`;
  const operated = route[2] ? id(route[2]) : null;
  const action = route[3];
  const testing = models && action === "connection-tests";
  if (method !== "GET" && !testing) await store.lock();
  const revision = operated
    ? (
        await sql<
          ProfileRow & { preferences: unknown }
        >`select * from ${table} where id=${operated}`.execute(store.tx)
      ).rows[0]
    : undefined;
  if (operated) {
    if (!revision) throw new IdentityError(404);
    await requireScope(store, revision);
  }
  if (method === "GET" && !action) {
    const scopeId = query.get("space");
    if (scopeId !== null)
      await requireScope(store, { scope: "space", scope_key: id(scopeId) });
    return (
      await sql`select ${projection} from ${table} where (${operated}::uuid is null or id=${operated})
      ${operated ? sql` ` : sql`and (scope <> 'space' or scope_key=${scopeId})`}
      order by created_at desc,id limit 100`.execute(store.tx)
    ).rows;
  }

  const created = randomUUID();
  let target = operated;
  if (method === "POST" && (!operated || action === "restore")) {
    const scope = revision ?? suppliedScope(body);
    await requireScope(store, scope);
    if (models) {
      const p = await profileFrom(
        store,
        created,
        revision ? {} : body,
        revision,
      );
      await sql`insert into ${table}(tenant_id,id,model,provider,endpoint_alias,credential_ciphertext,credential_fingerprint,settings,scope,scope_key,restored_from)
        values (${store.tenant},${created},${p.model},${p.provider},${p.endpoint_alias},${p.credential_ciphertext},${p.fingerprint},
          ${JSON.stringify(p.settings)}::jsonb,${scope.scope},${scope.scope_key},${operated})`.execute(
        store.tx,
      );
    } else {
      const preferences = instructionPreferences(
        revision ? revision.preferences : body.preferences,
      );
      await sql`insert into ${table}(tenant_id,id,preferences,scope,scope_key,restored_from)
        values(${store.tenant},${created},${JSON.stringify(preferences)}::jsonb,${scope.scope},${scope.scope_key},${operated})`.execute(
        store.tx,
      );
    }
    target = created;
  } else if (method === "PATCH" && !action && revision) {
    if (
      revision.state !== "draft" ||
      body.scope !== undefined ||
      body.scopeId !== undefined
    )
      throw new IdentityError(409);
    if (models) {
      const p = await profileFrom(store, revision.id, body, revision);
      await sql`update ${table} set model=${p.model},provider=${p.provider},endpoint_alias=${p.endpoint_alias},
        credential_ciphertext=${p.credential_ciphertext},credential_fingerprint=${p.fingerprint},
        settings=${JSON.stringify(p.settings)}::jsonb where id=${operated}`.execute(
        store.tx,
      );
    } else {
      const preferences = instructionPreferences(body.preferences);
      await sql`update ${table} set preferences=${JSON.stringify(preferences)}::jsonb,tested_at=null where id=${operated}`.execute(
        store.tx,
      );
    }
  } else if (method === "DELETE" && !action && revision) {
    await sql`update ${table} set state='retired' ${models ? sql`,credential_ciphertext=null,credential_fingerprint=null` : sql` `} where id=${operated}`.execute(
      store.tx,
    );
    if (revision.state === "active") await changeEpoch(store.tx, store.tenant);
  } else if (
    method === "POST" &&
    models &&
    action === "connection-tests" &&
    revision
  ) {
    if (
      revision.state !== "draft" ||
      !modelAllowed(store.tenant, revision.provider)
    )
      throw new IdentityError(409);
    await reserveGenerationSlot(store.tx, store.tenant, true);
    const probe = await administeredModel(
      store,
      stillAuthenticated,
      revision,
      (cancellation) =>
        generateSelection(
          store.tenant,
          revision,
          "Question intentionally has no authorized evidence.",
          [],
          null,
          { reserveBudget, cancellation },
        ),
    );
    if (probe.disposition !== "abstained" || probe.indices.length)
      throw new IdentityError(409);
    // The draft may have changed while the model was answering.
    await store.lock();
    if (
      !(await stillAuthenticated()) ||
      !(await store.canGovern(
        revision.scope === "space" ? revision.scope_key : null,
      ))
    )
      throw new IdentityError(403);
    const validated =
      await sql`update ${table} set state='validated' where id=${operated} and state='draft'
        and (model,provider,settings)=(${revision.model},${revision.provider},${JSON.stringify(revision.settings)}::jsonb)
        and endpoint_alias is not distinct from ${revision.endpoint_alias}
        and credential_ciphertext is not distinct from ${revision.credential_ciphertext} returning id`.execute(
        store.tx,
      );
    if (!validated.rows.length) throw new IdentityError(409);
  } else if (method === "POST" && !models && action === "tests" && revision) {
    const preferences = instructionPreferences(revision.preferences);
    if (revision.state === "draft")
      await sql`update ${table} set tested_at=clock_timestamp() where id=${operated}`.execute(
        store.tx,
      );
    await audit(
      store.tx,
      store.tenant,
      actor.id,
      "knowledge.configuration.tests",
      "success",
      operated,
    );
    return { id: operated, preferences, valid: true };
  } else if (method === "POST" && action === "activate" && revision) {
    if (
      revision.state !== (models ? "validated" : "draft") ||
      (!models && !revision.tested_at)
    )
      throw new IdentityError(409);
    if (models) {
      if (!modelAllowed(store.tenant, revision.provider))
        throw new IdentityError(409);
      const reviewed =
        await sql`select 1 from km.knowledge_evaluation_runs where profile_id=${operated}
        and dataset_version=${datasetVersion} and metrics->>'evidenceMode'=${modelEvidenceMode} and approved_at is not null limit 1`.execute(
          store.tx,
        );
      if (!reviewed.rows.length) throw new IdentityError(409);
    }
    await sql`update ${table} set state='retired' ${models ? sql`,credential_ciphertext=null,credential_fingerprint=null` : sql` `} where state='active'
      and scope=${revision.scope} and scope_key=${revision.scope_key}`.execute(
      store.tx,
    );
    await sql`update ${table} set state='active' where id=${operated}`.execute(
      store.tx,
    );
    await changeEpoch(store.tx, store.tenant);
  } else throw new IdentityError(404);
  const operation =
    action ??
    (method === "PATCH" ? "edit" : method === "DELETE" ? "retire" : "create");
  await audit(
    store.tx,
    store.tenant,
    actor.id,
    "knowledge.configuration." + operation,
    "success",
    target,
  );
  return (
    await sql`select ${projection} from ${table} where id=${target}`.execute(
      store.tx,
    )
  ).rows[0];
}
