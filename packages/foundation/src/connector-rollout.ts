import { lstatSync, readFileSync } from "node:fs";
import { sql, type RawBuilder } from "kysely";
import type { TenantTransaction } from "./index.js";
// Synthetic integration is enabled only by the disposable smoke deployment.
const fixtureProviders = new Set([
  "github",
  "gitlab",
  "bitbucket",
  "drive",
  "sharepoint",
  "onedrive",
  "confluence",
  "notion",
  "s3",
  "gcs",
  "crawler",
]);

// Admission requires a reviewed G4 decision and code change for each provider.
const productionProviders: readonly string[] = [];

export function fixtureExecution(env: NodeJS.ProcessEnv, marker: () => string) {
  if (
    env.KM_SYNTHETIC_CONNECTOR_FIXTURES !== "1" ||
    env.KM_EXECUTION_CLASS !== "disposable-smoke"
  )
    return false;
  try {
    return marker() === "knowledge-manager:disposable-smoke:v1\n";
  } catch {
    return false;
  }
}

export const synthetic = fixtureExecution(process.env, () => {
  const path = "/run/km-smoke/connector-fixtures";
  const marker = lstatSync(path);
  if (!marker.isFile() || (marker.mode & 0o222) !== 0 || marker.size > 64)
    return "";
  return readFileSync(path, "utf8");
});

export function connectorEnabled(
  provider: string | null,
  fixtures = synthetic,
) {
  const name = provider ?? "crawler";
  return (
    productionProviders.includes(name) ||
    (fixtures && fixtureProviders.has(name))
  );
}

export function enabledConnectorProviders() {
  return [...fixtureProviders].filter((provider) => connectorEnabled(provider));
}

// Read-only connections approved by the owner on 2026-12-28. The operator
// releases each one for each organization, and every query reads it again.
export const connectedProviders = ["github", "gcs", "drive"] as const;
export type ConnectedProvider = (typeof connectedProviders)[number];

// Files sent by people need no connection. "source" is the alias of a row of
// km.ingest_sources.
export const releasedSource = (source: "s" | "source") => {
  const row = sql.raw(source);
  return sql`(${row}.provider='upload' or exists(select from km.source_releases released
    where released.tenant_id=${row}.tenant_id and released.provider=${row}.provider and released.enabled))`;
};

export async function releasedProviders(
  tx: TenantTransaction,
  tenant: string,
): Promise<ConnectedProvider[]> {
  const { rows } = await sql<{ provider: string }>`
    select provider from km.source_releases where tenant_id=${tenant} and enabled`.execute(
    tx,
  );
  return connectedProviders.filter((name) =>
    rows.some(({ provider }) => provider === name),
  );
}

export function unhomologatedLineage(
  tenant: string,
  resource: string | RawBuilder<unknown>,
) {
  return sql`exists (
    with recursive lineage(id,parent_id) as (
      select id,parent_id from km.identity_resources where tenant_id=${tenant} and id=${resource}
      union select r.id,r.parent_id from km.identity_resources r join lineage l on l.parent_id=r.id
      where r.tenant_id=${tenant}
    ), origins as (
      select tenant_id,page_id,source_id from km.ingest_origin_acl where tenant_id=${tenant}
      union all
      select tenant_id,page_id,source_id from km.ingest_objects where tenant_id=${tenant}
      union all
      select tenant_id,id,source_id from km.wiki_pages where tenant_id=${tenant} and source_id is not null
    )
    select from origins origin join lineage l on l.id=origin.page_id
    left join km.ingest_sources source on (source.tenant_id,source.id)=(origin.tenant_id,origin.source_id)
    where source.id is null or source.revoked_at is not null
      or (source.direct and (source.access_state<>'ok'
        or not ${releasedSource("source")}))
      or (not source.direct
        and not (coalesce(source.provider,'crawler')=any(${enabledConnectorProviders()}::text[])))
  )`;
}
