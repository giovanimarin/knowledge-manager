-- Which connectors each organization may read from. The operator decides it on
-- the screen, one connector at a time, and every query asks here again.
CREATE TABLE km.source_releases (
 tenant_id uuid NOT NULL REFERENCES km.organizations(tenant_id) ON DELETE CASCADE,
 provider text NOT NULL CHECK(provider IN ('github','gcs','drive')),
 enabled boolean NOT NULL,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,provider)
);
ALTER TABLE km.source_releases ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.source_releases FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.source_releases
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
CREATE POLICY control_migration_owner ON km.source_releases TO km_migrate USING (true) WITH CHECK (true);
GRANT SELECT ON km.source_releases TO km_app;
CREATE POLICY control_migration_owner ON km.ingest_sources TO km_migrate USING (true) WITH CHECK (true);
CREATE POLICY control_migration_owner ON km.editor_space_policy TO km_migrate USING (true) WITH CHECK (true);

-- Released again: hidden until the origin confirms that it can still be read.
ALTER TABLE km.ingest_sources DROP CONSTRAINT ingest_sources_access_state_check;
ALTER TABLE km.ingest_sources ADD CONSTRAINT ingest_sources_access_state_check
 CHECK(access_state IN ('ok','denied','checking'));

CREATE FUNCTION km.control_source_release(company uuid, chosen text, desired boolean)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE released boolean;
BEGIN
 IF chosen NOT IN ('github','gcs','drive') THEN RETURN NULL; END IF;
 PERFORM pg_advisory_xact_lock(71189004,hashtext(company::text));
 IF NOT EXISTS(SELECT FROM km.organizations WHERE tenant_id=company
   AND (state='active' OR (NOT desired AND state='suspended'))) THEN RETURN NULL; END IF;
 SELECT enabled INTO released FROM km.source_releases WHERE tenant_id=company AND provider=chosen;
 IF coalesce(released,false)=desired THEN RETURN desired; END IF;
 INSERT INTO km.source_releases(tenant_id,provider,enabled) VALUES(company,chosen,desired)
  ON CONFLICT(tenant_id,provider) DO UPDATE SET enabled=excluded.enabled,changed_at=clock_timestamp();
 -- What was read before returns only after the origin confirms the access again.
 -- Withdrawing prepares it, so a later release never shows stale content. The
 -- new version discards a reading that was under way.
 UPDATE km.ingest_sources SET sync_attempts=0,credential_version=credential_version+1,
   access_state=CASE WHEN access_state='ok' THEN 'checking' ELSE access_state END,
   sync_error=CASE WHEN desired THEN NULL ELSE sync_error END,
   next_sync_at=CASE WHEN desired THEN now() ELSE next_sync_at END
  WHERE tenant_id=company AND provider=chosen AND direct AND revoked_at IS NULL;
 -- An answer being written is checked against this number before it is delivered.
 UPDATE km.organizations SET policy_epoch=policy_epoch+1 WHERE tenant_id=company;
 INSERT INTO km.identity_audit(tenant_id,action,outcome)
  VALUES(company,CASE WHEN desired THEN 'source.connector.released' ELSE 'source.connector.disabled' END,'success');
 RETURN desired;
END $$;
REVOKE ALL ON FUNCTION km.control_source_release(uuid,text,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_source_release(uuid,text,boolean) TO km_app;

-- What the operator sees: counts, dates and the kind of problem. No names of
-- files, folders, repositories or people.
CREATE FUNCTION km.control_source_overview()
RETURNS TABLE(tenant_id uuid,provider text,enabled boolean,connections integer,
 last_read_at timestamptz,waiting integer,problems text[])
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH live AS (
  -- A paused connection is not read, so its state would never change by itself.
  SELECT s.tenant_id,s.provider,s.synced_at,s.access_state,CASE
    WHEN NOT EXISTS(SELECT FROM km.memberships m WHERE (m.tenant_id,m.id)=(s.tenant_id,s.created_by)
      AND m.state='active' AND (m.guest_until IS NULL OR m.guest_until>now())) THEN 'owner_left'
    WHEN EXISTS(SELECT FROM km.editor_space_policy e
      WHERE (e.tenant_id,e.space_id)=(s.tenant_id,s.space_id) AND e.approval_required) THEN 'approval_required'
    ELSE s.sync_error END sync_error
  FROM km.ingest_sources s
  WHERE s.direct AND s.revoked_at IS NULL AND s.provider IN ('github','gcs','drive')
 )
 SELECT tenant_id,provider,coalesce(r.enabled,false),count(l.tenant_id)::int,max(l.synced_at),
  count(*) FILTER (WHERE l.access_state='checking')::int,
  coalesce(array_agg(DISTINCT l.sync_error) FILTER (WHERE l.sync_error IS NOT NULL),'{}')
 FROM km.source_releases r FULL JOIN live l USING(tenant_id,provider)
 GROUP BY tenant_id,provider,r.enabled ORDER BY tenant_id,provider;
$$;
REVOKE ALL ON FUNCTION km.control_source_overview() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_source_overview() TO km_app;
