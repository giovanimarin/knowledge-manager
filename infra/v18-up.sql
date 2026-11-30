CREATE TABLE km.knowledge_model_budget (
 tenant_id uuid NOT NULL REFERENCES km.organizations ON DELETE CASCADE,
 day date NOT NULL,
 reserved_units bigint NOT NULL CHECK (reserved_units > 0),
 PRIMARY KEY (tenant_id,day)
);
ALTER TABLE km.knowledge_model_budget ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.knowledge_model_budget FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.knowledge_model_budget
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
GRANT SELECT, INSERT, UPDATE ON km.knowledge_model_budget TO km_app;

ALTER TABLE km.knowledge_instruction_revisions ADD COLUMN tested_at timestamptz;
ALTER TABLE km.knowledge_usage_daily ADD COLUMN model_revision uuid NOT NULL
 DEFAULT '00000000-0000-0000-0000-000000000000';
ALTER TABLE km.knowledge_usage_daily DROP CONSTRAINT knowledge_usage_daily_pkey;
ALTER TABLE km.knowledge_usage_daily ADD PRIMARY KEY(tenant_id,day,operation,evidence_mode,model_revision);
