ALTER TABLE km.knowledge_usage_daily ADD COLUMN evidence_mode text NOT NULL DEFAULT 'legacy'
 CHECK(evidence_mode IN ('legacy','no-model','cache','stub','unverified-provider'));
ALTER TABLE km.knowledge_usage_daily DROP CONSTRAINT knowledge_usage_daily_pkey;
ALTER TABLE km.knowledge_usage_daily ADD PRIMARY KEY(tenant_id,day,operation,evidence_mode);
