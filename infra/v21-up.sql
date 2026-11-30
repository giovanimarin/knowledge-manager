CREATE TABLE km.idp_connections (
 tenant_id uuid NOT NULL REFERENCES km.organizations, id uuid NOT NULL,
 name text NOT NULL, protocol text NOT NULL CHECK(protocol IN ('oidc','saml')),
 config jsonb NOT NULL, credential text, enabled boolean NOT NULL DEFAULT false,
 verified_at timestamptz, revision integer NOT NULL DEFAULT 1,
 PRIMARY KEY(tenant_id,id)
);
CREATE TABLE km.external_identities (
 tenant_id uuid NOT NULL, id uuid NOT NULL, connection_id uuid NOT NULL, member_id uuid NOT NULL,
 issuer text NOT NULL, subject text NOT NULL, revoked_at timestamptz,
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,connection_id,issuer,subject),
 FOREIGN KEY(tenant_id,connection_id) REFERENCES km.idp_connections,
 FOREIGN KEY(tenant_id,member_id) REFERENCES km.memberships
);
CREATE TABLE km.federated_group_members (
 tenant_id uuid NOT NULL, identity_id uuid NOT NULL, group_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,identity_id,group_id),
 FOREIGN KEY(tenant_id,identity_id) REFERENCES km.external_identities ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,group_id) REFERENCES km.identity_groups ON DELETE CASCADE
);
CREATE VIEW km.effective_group_members WITH (security_invoker=true) AS
 SELECT tenant_id,member_id,group_id FROM km.identity_group_members
 UNION SELECT e.tenant_id,e.member_id,g.group_id FROM km.external_identities e
 JOIN km.federated_group_members g ON (g.tenant_id,g.identity_id)=(e.tenant_id,e.id)
 JOIN km.idp_connections c ON (c.tenant_id,c.id)=(e.tenant_id,e.connection_id)
 WHERE e.revoked_at IS NULL AND c.enabled;
GRANT SELECT ON km.effective_group_members TO km_app;
CREATE TABLE km.sso_attempts (
 tenant_id uuid NOT NULL, digest text NOT NULL, connection_id uuid NOT NULL, revision integer NOT NULL,
 browser text NOT NULL, payload jsonb NOT NULL, expires_at timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,digest), FOREIGN KEY(tenant_id,connection_id) REFERENCES km.idp_connections
);
CREATE TABLE km.sso_replays (
 tenant_id uuid NOT NULL, connection_id uuid NOT NULL, digest text NOT NULL, expires_at timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,connection_id,digest), FOREIGN KEY(tenant_id,connection_id) REFERENCES km.idp_connections
);
CREATE INDEX ON km.sso_attempts(tenant_id,expires_at);
CREATE INDEX ON km.sso_replays(tenant_id,expires_at);
ALTER TABLE km.organizations ADD COLUMN require_sso boolean NOT NULL DEFAULT false;
ALTER TABLE km.memberships ADD COLUMN sso_emergency boolean NOT NULL DEFAULT false;
ALTER TABLE km.session_families ADD COLUMN external_identity_id uuid, ADD COLUMN external_session_digest text,
 ADD FOREIGN KEY(tenant_id,external_identity_id) REFERENCES km.external_identities;
ALTER TABLE km.proofs ADD COLUMN external_identity_id uuid,
 ADD FOREIGN KEY(tenant_id,external_identity_id) REFERENCES km.external_identities;
DO $$
DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['idp_connections','external_identities','federated_group_members','sso_attempts','sso_replays'] LOOP
  EXECUTE format('ALTER TABLE km.%I ENABLE ROW LEVEL SECURITY',relation);
  EXECUTE format('ALTER TABLE km.%I FORCE ROW LEVEL SECURITY',relation);
  EXECUTE format('CREATE POLICY tenant_scope ON km.%I USING (tenant_id=nullif(current_setting(''km.tenant_id'',true),'''')::uuid)',relation);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON km.%I TO km_app',relation);
 END LOOP;
END $$;
CREATE OR REPLACE FUNCTION km.member_requires_mfa(target_tenant uuid, target_member uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, km AS $$
 WITH RECURSIVE groups(id) AS (
   SELECT group_id FROM km.effective_group_members WHERE tenant_id=target_tenant AND member_id=target_member
   UNION
   SELECT e.parent_id FROM km.identity_group_edges e JOIN groups g ON g.id=e.child_id
   WHERE e.tenant_id=target_tenant
 )
 SELECT EXISTS (
   SELECT FROM km.identity_groups g WHERE g.tenant_id=target_tenant AND g.id IN (SELECT id FROM groups) AND g.require_mfa
 ) OR EXISTS (
   SELECT FROM km.identity_grants g JOIN km.identity_roles r USING (tenant_id)
   WHERE g.tenant_id=target_tenant AND r.id=g.role_id AND r.require_mfa AND g.effect='allow'
     AND (g.member_id=target_member OR g.group_id IN (SELECT id FROM groups))
     AND g.valid_from<=now() AND (g.valid_until IS NULL OR g.valid_until>now())
 );
$$;
GRANT UPDATE (require_sso) ON km.organizations TO km_app;
