CREATE TABLE km.deployment_requests (
 tenant_id uuid NOT NULL REFERENCES km.organizations(tenant_id),
 id uuid NOT NULL,
 actor_id uuid NOT NULL,
 kind text NOT NULL CHECK (kind IN ('migration','restore')),
 target_tenant_id uuid NOT NULL REFERENCES km.organizations(tenant_id),
 deployment_id uuid NOT NULL,
 artifact_id uuid,
 state text NOT NULL DEFAULT 'requested' CHECK (
   state IN ('requested','running','smoke_required','completed','failed','cancelled')
 ),
 requested_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY (tenant_id,id),
 CHECK ((kind='restore')=(artifact_id IS NOT NULL))
);
ALTER TABLE km.deployment_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.deployment_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.deployment_requests
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE(state) ON km.deployment_requests TO km_app;
