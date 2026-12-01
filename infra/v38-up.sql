-- The migration owner executes C7's fixed SQL functions. The runtime role
-- retains its original tenant policies, including on the same tables.
CREATE POLICY control_migration_owner ON km.organizations TO km_migrate USING (true) WITH CHECK (true);
CREATE POLICY control_migration_owner ON km.memberships TO km_migrate USING (true) WITH CHECK (true);
CREATE POLICY control_migration_owner ON km.identity_roles TO km_migrate USING (true) WITH CHECK (true);
CREATE POLICY control_migration_owner ON km.session_families TO km_migrate USING (true) WITH CHECK (true);
CREATE POLICY control_migration_owner ON km.channel_links TO km_migrate USING (true) WITH CHECK (true);
CREATE POLICY control_migration_owner ON km.identity_audit TO km_migrate USING (true) WITH CHECK (true);
CREATE POLICY control_migration_owner ON km.proofs TO km_migrate USING (true) WITH CHECK (true);
CREATE POLICY control_migration_owner ON km.wiki_attachments TO km_migrate USING (true) WITH CHECK (true);

CREATE FUNCTION km.control_tenants(cursor_id uuid)
RETURNS TABLE(tenant_id uuid,name text,state text,member_count bigint)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT o.tenant_id,o.name,o.state,(SELECT count(*) FROM km.memberships m WHERE m.tenant_id=o.tenant_id AND m.state='active')
  FROM km.organizations o WHERE cursor_id IS NULL OR o.tenant_id>cursor_id ORDER BY o.tenant_id LIMIT 51;
$$;
CREATE FUNCTION km.control_lifecycle(target uuid, desired text, operator_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
  IF desired NOT IN ('active','suspended') THEN RETURN false; END IF;
  UPDATE km.organizations SET state=desired,policy_epoch=policy_epoch+1
    WHERE tenant_id=target AND state IN ('active','suspended') AND state<>desired;
  IF NOT FOUND THEN RETURN false; END IF;
  IF desired='suspended' THEN
    UPDATE km.session_families SET revoked_at=clock_timestamp()
      WHERE tenant_id=target AND revoked_at IS NULL;
    UPDATE km.channel_links SET revoked_at=clock_timestamp()
      WHERE tenant_id=target AND revoked_at IS NULL;
  END IF;
  INSERT INTO km.identity_audit(tenant_id,action,outcome,resource_id)
    VALUES(target,'platform.tenant.'||desired,'success',target);
  RETURN true;
END $$;
REVOKE ALL ON FUNCTION km.control_tenants(uuid),km.control_lifecycle(uuid,text,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_tenants(uuid),km.control_lifecycle(uuid,text,uuid) TO km_app;

CREATE TABLE km.organization_branding (
 tenant_id uuid PRIMARY KEY REFERENCES km.organizations(tenant_id),
 label text NOT NULL CHECK (length(label) BETWEEN 1 AND 80),
 accent text NOT NULL CHECK (accent ~ '^#[a-fA-F0-9]{6}$')
);
ALTER TABLE km.organization_branding ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.organization_branding FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.organization_branding
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE ON km.organization_branding TO km_app;
