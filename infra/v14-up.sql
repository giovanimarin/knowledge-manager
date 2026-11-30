CREATE INDEX ingest_objects_by_page ON km.ingest_objects(tenant_id,page_id) WHERE page_id IS NOT NULL;

CREATE TABLE km.knowledge_model_profiles (
 tenant_id uuid NOT NULL REFERENCES km.organizations ON DELETE CASCADE,
 id uuid NOT NULL, model text NOT NULL,
 state text NOT NULL CHECK(state IN ('draft','validated','active','retired')) DEFAULT 'draft',
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(tenant_id,id)
);
CREATE UNIQUE INDEX knowledge_one_active_model ON km.knowledge_model_profiles (tenant_id) WHERE state='active';

CREATE TABLE km.knowledge_instruction_revisions (
 tenant_id uuid NOT NULL REFERENCES km.organizations ON DELETE CASCADE,
 id uuid NOT NULL, preferences jsonb NOT NULL, restored_from uuid,
 state text NOT NULL CHECK(state IN ('draft','active','retired')) DEFAULT 'draft',
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,restored_from) REFERENCES km.knowledge_instruction_revisions
);
CREATE UNIQUE INDEX knowledge_one_active_instruction ON km.knowledge_instruction_revisions (tenant_id) WHERE state='active';

CREATE TABLE km.knowledge_evaluation_runs (
 tenant_id uuid NOT NULL, id uuid NOT NULL, profile_id uuid NOT NULL,
 dataset_version text NOT NULL, metrics jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), approved_at timestamptz,
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,profile_id) REFERENCES km.knowledge_model_profiles
);

DO $$
DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['knowledge_model_profiles','knowledge_instruction_revisions','knowledge_evaluation_runs'] LOOP
  EXECUTE format('ALTER TABLE km.%I ENABLE ROW LEVEL SECURITY',relation);
  EXECUTE format('ALTER TABLE km.%I FORCE ROW LEVEL SECURITY',relation);
  EXECUTE format('CREATE POLICY tenant_scope ON km.%I USING (tenant_id=nullif(current_setting(''km.tenant_id'',true),'''')::uuid)',relation);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE ON km.%I TO km_app',relation);
 END LOOP;
END $$;
