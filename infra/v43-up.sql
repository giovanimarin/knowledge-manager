CREATE TABLE km.trial_model_credit (
 tenant_id uuid PRIMARY KEY REFERENCES km.tenant_entitlements(tenant_id),
 reserved_microcents bigint NOT NULL CHECK (reserved_microcents>=0)
);
ALTER TABLE km.trial_model_credit ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.trial_model_credit FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.trial_model_credit
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE(reserved_microcents) ON km.trial_model_credit TO km_app;
