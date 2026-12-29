-- Which organizations may use the local AI. The operator decides it on the
-- screen, and every use asks here again.
CREATE TABLE km.local_ai (
 tenant_id uuid PRIMARY KEY REFERENCES km.organizations(tenant_id) ON DELETE CASCADE,
 enabled boolean NOT NULL,
 model text CHECK(length(model) BETWEEN 1 AND 150),
 state text NOT NULL CHECK(state IN ('off','preparing','evaluating','on','error')),
 problem text CHECK(length(problem)<=40),
 -- Changes with each request, so work begun for an earlier one is discarded.
 request_id uuid NOT NULL DEFAULT gen_random_uuid(),
 attempts integer NOT NULL DEFAULT 0,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 CHECK(enabled=(state<>'off')),
 CHECK(NOT enabled OR model IS NOT NULL)
);
ALTER TABLE km.local_ai ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.local_ai FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.local_ai
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
CREATE POLICY control_migration_owner ON km.local_ai TO km_migrate USING (true) WITH CHECK (true);
-- The runtime reports progress. Only the function below releases or withdraws.
GRANT SELECT,UPDATE(state,problem,attempts,changed_at) ON km.local_ai TO km_app;

CREATE POLICY control_migration_owner ON km.knowledge_model_profiles TO km_migrate USING (true) WITH CHECK (true);
CREATE POLICY control_migration_owner ON km.ingest_profiles TO km_migrate USING (true) WITH CHECK (true);
CREATE POLICY control_migration_owner ON km.ingest_generations TO km_migrate USING (true) WITH CHECK (true);
CREATE POLICY control_migration_owner ON km.ingest_jobs TO km_migrate USING (true) WITH CHECK (true);

-- Lists kept in environment files before this version enter the database once.
CREATE TABLE km.installation_imports (
 name text PRIMARY KEY,
 imported_at timestamptz NOT NULL DEFAULT clock_timestamp()
);

CREATE FUNCTION km.control_local_ai(target uuid, desired boolean, chosen text)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE current_row km.local_ai%ROWTYPE; retired integer;
BEGIN
 PERFORM pg_advisory_xact_lock(71189004,hashtext(target::text));
 IF NOT EXISTS(SELECT FROM km.organizations WHERE tenant_id=target
   AND (state='active' OR (NOT desired AND state='suspended'))) THEN RETURN NULL; END IF;
 SELECT * INTO current_row FROM km.local_ai WHERE tenant_id=target FOR UPDATE;
 IF desired THEN
   IF chosen IS NULL OR chosen !~ '^[a-zA-Z0-9][a-zA-Z0-9_.:/-]{0,149}$' THEN RETURN NULL; END IF;
   IF current_row.enabled AND current_row.model=chosen AND current_row.state<>'error' THEN
     RETURN current_row.request_id;
   END IF;
   INSERT INTO km.local_ai(tenant_id,enabled,model,state) VALUES(target,true,chosen,'preparing')
   ON CONFLICT(tenant_id) DO UPDATE SET enabled=true,model=excluded.model,state='preparing',
     problem=NULL,attempts=0,request_id=gen_random_uuid(),changed_at=clock_timestamp()
   RETURNING * INTO current_row;
   INSERT INTO km.identity_audit(tenant_id,action,outcome) VALUES(target,'knowledge.local-ai.released','success');
   RETURN current_row.request_id;
 END IF;
 IF current_row.enabled IS NOT TRUE THEN RETURN current_row.request_id; END IF;
 UPDATE km.local_ai SET enabled=false,state='off',problem=NULL,attempts=0,
   request_id=gen_random_uuid(),changed_at=clock_timestamp()
   WHERE tenant_id=target RETURNING * INTO current_row;
 UPDATE km.knowledge_model_profiles SET state='retired'
   WHERE tenant_id=target AND provider='ollama' AND state='active';
 -- Search returns to the built-in index once every page is processed again.
 UPDATE km.ingest_profiles SET state='retired'
   WHERE tenant_id=target AND state IN ('active','building');
 GET DIAGNOSTICS retired=ROW_COUNT;
 IF retired>0 THEN
   INSERT INTO km.ingest_jobs(tenant_id,id,page_id,publication_id,kind)
     SELECT tenant_id,gen_random_uuid(),page_id,publication_id,'reprocess'
     FROM km.ingest_generations WHERE tenant_id=target;
 END IF;
 -- An answer being written is checked against this number before it is delivered.
 UPDATE km.organizations SET policy_epoch=policy_epoch+1 WHERE tenant_id=target;
 INSERT INTO km.identity_audit(tenant_id,action,outcome) VALUES(target,'knowledge.local-ai.disabled','success');
 RETURN current_row.request_id;
END $$;
REVOKE ALL ON FUNCTION km.control_local_ai(uuid,boolean,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_local_ai(uuid,boolean,text) TO km_app;

-- What the operator sees: the state of each organization, never its content.
CREATE FUNCTION km.control_local_ai_overview()
RETURNS TABLE(tenant_id uuid,enabled boolean,model text,state text,problem text,
 changed_at timestamptz,answering text,search text)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.tenant_id,a.enabled,a.model,a.state,a.problem,a.changed_at,
  (SELECT p.model FROM km.knowledge_model_profiles p WHERE p.tenant_id=a.tenant_id
    AND p.state='active' AND p.provider='ollama' AND p.scope='tenant' LIMIT 1),
  (SELECT i.state FROM km.ingest_profiles i WHERE i.tenant_id=a.tenant_id
    ORDER BY i.version DESC LIMIT 1)
 FROM km.local_ai a ORDER BY a.tenant_id;
$$;
REVOKE ALL ON FUNCTION km.control_local_ai_overview() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_local_ai_overview() TO km_app;

CREATE FUNCTION km.local_ai_waiting() RETURNS TABLE(tenant_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT a.tenant_id FROM km.local_ai a JOIN km.organizations o USING(tenant_id)
 WHERE a.state IN ('preparing','evaluating') AND o.state='active'
 ORDER BY a.changed_at LIMIT 8;
$$;
REVOKE ALL ON FUNCTION km.local_ai_waiting() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.local_ai_waiting() TO km_app;
