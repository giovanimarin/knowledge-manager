ALTER TABLE km.knowledge_instruction_revisions ADD COLUMN scope text NOT NULL DEFAULT 'tenant',
 ADD COLUMN scope_key text NOT NULL DEFAULT '',
 ADD CONSTRAINT knowledge_instruction_scope CHECK (
   (scope='tenant' AND scope_key='') OR (scope='space' AND scope_key ~ '^[a-f0-9-]{36}$')
   OR (scope='channel' AND scope_key='web')
 );
DROP INDEX km.knowledge_one_active_instruction;
CREATE UNIQUE INDEX knowledge_one_active_instruction ON km.knowledge_instruction_revisions(tenant_id,scope,scope_key) WHERE state='active';

CREATE TABLE km.knowledge_usage_daily (
 tenant_id uuid NOT NULL REFERENCES km.organizations ON DELETE CASCADE,
 day date NOT NULL, operation text NOT NULL CHECK(operation IN ('search','answer')),
 requests bigint NOT NULL DEFAULT 0, cache_hits bigint NOT NULL DEFAULT 0,
 model_calls bigint NOT NULL DEFAULT 0, input_tokens bigint NOT NULL DEFAULT 0,
 output_tokens bigint NOT NULL DEFAULT 0, latency_ms bigint NOT NULL DEFAULT 0,
 PRIMARY KEY(tenant_id,day,operation)
);
ALTER TABLE km.knowledge_usage_daily ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.knowledge_usage_daily FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.knowledge_usage_daily USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE ON km.knowledge_usage_daily TO km_app;
