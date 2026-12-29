-- Takes one organization back to the moment of a backup. The others are not
-- touched, and people, permissions and settings stay as they are now.
CREATE TABLE km.company_restores (
 id uuid PRIMARY KEY REFERENCES km.maintenance_jobs(id),
 tenant_id uuid NOT NULL REFERENCES km.organizations,
 backup_id uuid NOT NULL REFERENCES km.backups(id),
 taken_at timestamptz NOT NULL,
 -- The backup made right before the change, which allows undoing it.
 safety_id uuid REFERENCES km.backups(id),
 undo_of uuid REFERENCES km.company_restores(id),
 done_at timestamptz,
 pause_ms integer CHECK(pause_ms>=0), changed_rows bigint, late_changes integer,
 -- Pages left out because what protected them no longer exists.
 held integer,
 -- Files to erase from the disk if nothing uses them.
 leaving uuid[],
 -- The safety backup being made, to clean after a stop.
 copying uuid
);
-- The access that something had when a change took it out. If it comes back, it
-- comes with this, and not with what an older backup says.
CREATE TABLE km.departed_access (
 tenant_id uuid NOT NULL REFERENCES km.organizations ON DELETE CASCADE,
 id uuid NOT NULL,
 parent_id uuid, classification text,
 -- Whether it had rules of its own, that protected what was below it.
 ruled boolean NOT NULL,
 withdrawn boolean NOT NULL DEFAULT false,
 content jsonb NOT NULL,
 PRIMARY KEY(tenant_id,id)
);
ALTER TABLE km.departed_access ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.departed_access FORCE ROW LEVEL SECURITY;
GRANT INSERT,UPDATE,DELETE ON km.departed_access TO km_maintenance;
CREATE POLICY control_migration_owner ON km.departed_access TO km_migrate USING (true) WITH CHECK (true);
-- Suspending someone erases what they could reach, also what is kept here, so it
-- does not come back if they are admitted again.
CREATE FUNCTION km.forget_departed_access() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE km.departed_access d SET content=jsonb_set(d.content,'{identity_grants}',coalesce((
   SELECT jsonb_agg(g) FROM jsonb_array_elements(d.content->'identity_grants') g
   WHERE g->>'member_id' IS DISTINCT FROM NEW.id::text OR g->>'effect'='deny'),'[]'))
  WHERE d.tenant_id=NEW.tenant_id AND d.content->'identity_grants' @> jsonb_build_array(jsonb_build_object('member_id',NEW.id));
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION km.forget_departed_access() FROM PUBLIC;
CREATE TRIGGER forget_departed_access AFTER UPDATE OF state ON km.memberships
 FOR EACH ROW WHEN (NEW.state<>'active' AND OLD.state='active') EXECUTE FUNCTION km.forget_departed_access();
GRANT UPDATE(keep) ON km.backups TO km_maintenance;
ALTER TABLE km.company_restores ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.company_restores FORCE ROW LEVEL SECURITY;
CREATE POLICY control_migration_owner ON km.company_restores TO km_migrate USING (true) WITH CHECK (true);
GRANT UPDATE(safety_id,done_at,pause_ms,changed_rows,late_changes,held,leaving,copying) ON km.company_restores TO km_maintenance;

ALTER TABLE km.maintenance_jobs DROP CONSTRAINT maintenance_jobs_kind_check;
ALTER TABLE km.maintenance_jobs DROP CONSTRAINT maintenance_jobs_origin_check;
ALTER TABLE km.maintenance_jobs
 ADD CONSTRAINT maintenance_jobs_kind_check CHECK(kind IN ('backup','test','catalog','recover','restore')),
 ADD CONSTRAINT maintenance_jobs_origin_check CHECK(origin IN ('manual','command','schedule','company','restore'));
CREATE UNIQUE INDEX maintenance_one_restore ON km.maintenance_jobs(kind) WHERE kind='restore' AND state IN ('queued','running');

-- What comes back is prepared here, out of the reach of the product.
DO $$ BEGIN
 EXECUTE 'RESET ROLE';
 -- Only a copy under way lives here, and it is left over when an older backup comes back.
 EXECUTE 'DROP SCHEMA IF EXISTS km_restore CASCADE';
 EXECUTE 'CREATE SCHEMA km_restore AUTHORIZATION km_maintenance';
 EXECUTE 'REVOKE ALL ON SCHEMA km_restore FROM PUBLIC';
 EXECUTE 'SET LOCAL ROLE km_migrate';
END $$;

-- The tables whose content comes from the backup. A test and the service itself
-- compare this list with the tables that exist.
DO $$
DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['identity_resources','identity_grants','private_resources','ingest_restricted_files',
  'ingest_origin_denials','wiki_spaces','ingest_sources','wiki_pages','wiki_templates','wiki_attachments','wiki_comments',
  'wiki_relations','editor_versions','editor_states','editor_reviews','editor_space_policy','editor_publications',
  'ingest_publication_files','knowledge_versions','knowledge_version_parts','knowledge_marks','ingest_objects',
  'ingest_progress','ingest_vectors','ingest_generations','ingest_chunks','conversations','conversation_turns',
  'conversation_shares','knowledge_gaps','knowledge_gap_questions'] LOOP
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON km.%I TO km_maintenance',relation);
 END LOOP;
END $$;
GRANT DELETE ON km.conversation_exports,km.conversation_attachments,km.channel_threads,km.channel_confirmations,
 km.ingest_jobs TO km_maintenance;
GRANT INSERT ON km.ingest_jobs,km.identity_audit TO km_maintenance;
GRANT UPDATE(policy_epoch) ON km.organizations TO km_maintenance;
GRANT UPDATE(revoked_at) ON km.session_families TO km_maintenance;

-- The change writes the frozen files itself, as they were.
CREATE OR REPLACE FUNCTION km.ingest_freeze_files() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user='km_maintenance' THEN RETURN NEW; END IF;
 INSERT INTO km.ingest_publication_files(tenant_id,page_id,publication_id,attachment_id,digest)
  SELECT tenant_id,page_id,NEW.id,id,sha256 FROM km.wiki_attachments
  WHERE tenant_id=NEW.tenant_id AND page_id=NEW.page_id AND scan_state='clean' AND superseded_at IS NULL;
 RETURN NEW;
END $$;
-- What leaves with the change was not erased by anyone. Undoing brings it back.
CREATE OR REPLACE FUNCTION km.record_erasure() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF session_user='km_maintenance' THEN RETURN NULL; END IF;
 INSERT INTO km.wiki_tombstones(tenant_id,id) VALUES(OLD.tenant_id,OLD.id) ON CONFLICT DO NOTHING;
 RETURN NULL;
END $$;
-- A question that the person took back does not return either.
CREATE TRIGGER record_erasure AFTER DELETE ON km.knowledge_gap_questions FOR EACH ROW EXECUTE FUNCTION km.record_erasure();

-- The counting below runs as the owner of the tables, over one organization.
DO $$
DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['wiki_pages','editor_versions','conversation_turns','ingest_chunks'] LOOP
  EXECUTE format('CREATE POLICY control_count ON km.%I FOR SELECT TO km_migrate USING (true)',relation);
 END LOOP;
END $$;
-- Only numbers. The operator does not see titles or content.
CREATE FUNCTION km.control_restore_preview(organization uuid, backup uuid) RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH chosen AS (SELECT b.taken_at FROM km.backups b WHERE b.id=backup AND b.erased_at IS NULL),
 first AS (SELECT v.page_id,min(v.saved_at) saved_at FROM km.editor_versions v WHERE v.tenant_id=organization GROUP BY v.page_id),
 pages AS (SELECT p.source_id,p.updated_at,coalesce(f.saved_at,p.updated_at) saved_at FROM km.wiki_pages p
  LEFT JOIN first f ON f.page_id=p.id LEFT JOIN km.ingest_sources s ON (s.tenant_id,s.id)=(p.tenant_id,p.source_id)
  WHERE p.tenant_id=organization AND (p.source_id IS NULL OR s.provider='upload')),
 weight AS (SELECT (SELECT count(*) FROM km.ingest_chunks c WHERE c.tenant_id=organization)
   +(SELECT count(*) FROM km.editor_versions v WHERE v.tenant_id=organization)
   +(SELECT count(*) FROM km.conversation_turns t WHERE t.tenant_id=organization) n)
 SELECT jsonb_build_object('name',o.name,'taken_at',chosen.taken_at,
  'pages_created',(SELECT count(*) FROM pages WHERE source_id IS NULL AND saved_at>chosen.taken_at),
  'pages_changed',(SELECT count(*) FROM pages WHERE source_id IS NULL AND saved_at<=chosen.taken_at AND updated_at>chosen.taken_at),
  'files_sent',(SELECT count(*) FROM pages WHERE source_id IS NOT NULL AND updated_at>chosen.taken_at),
  'questions',(SELECT count(*) FROM km.conversation_turns t WHERE t.tenant_id=organization AND t.created_at>chosen.taken_at),
  'pause_seconds',(SELECT greatest(2,ceil(weight.n*coalesce((SELECT max(r.pause_ms::numeric/greatest(r.changed_rows,1000))
    FROM km.company_restores r WHERE r.done_at IS NOT NULL),0.2)/1000)) FROM weight))
 FROM chosen,km.organizations o WHERE o.tenant_id=organization AND o.state<>'closed';
$$;
CREATE FUNCTION km.control_restore_request(organization uuid, backup uuid, typed text, undone uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE job uuid;
BEGIN
 PERFORM pg_advisory_xact_lock(71189057);
 IF undone IS NOT NULL THEN
  SELECT r.tenant_id,r.safety_id INTO organization,backup FROM km.company_restores r
   WHERE r.id=undone AND r.done_at IS NOT NULL
    -- Only the last change of the organization can be undone.
    AND NOT EXISTS(SELECT FROM km.company_restores n WHERE n.tenant_id=r.tenant_id AND n.done_at>r.done_at);
 END IF;
 INSERT INTO km.maintenance_jobs(kind,origin,backup_id,tenant_id)
  SELECT 'restore','manual',b.id,o.tenant_id FROM km.backups b,km.organizations o,km.maintenance_settings s
  WHERE b.id=backup AND b.erased_at IS NULL AND o.tenant_id=organization AND o.state<>'closed'
   AND btrim(o.name)=btrim(typed) AND s.recovery_recipient IS NOT NULL
   AND NOT EXISTS(SELECT FROM km.maintenance_jobs j WHERE j.kind='restore' AND j.state IN ('queued','running'))
  RETURNING id INTO job;
 IF job IS NOT NULL THEN
  INSERT INTO km.company_restores(id,tenant_id,backup_id,taken_at,undo_of)
   SELECT job,organization,b.id,b.taken_at,undone FROM km.backups b WHERE b.id=backup;
 END IF;
 RETURN job;
END $$;
CREATE FUNCTION km.control_restores() RETURNS jsonb
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
  'companies',(SELECT coalesce(jsonb_agg(jsonb_build_object('id',o.tenant_id,'name',o.name) ORDER BY o.name),'[]')
    FROM km.organizations o WHERE o.state<>'closed'),
  'restores',(SELECT coalesce(jsonb_agg(to_jsonb(x) ORDER BY x.created_at DESC),'[]') FROM (
   SELECT r.id,o.name,r.taken_at,j.state,j.stage,j.done,j.total,j.problem,j.created_at,r.done_at,r.pause_ms,r.late_changes,r.held,
    r.undo_of IS NOT NULL undo,
    r.done_at IS NOT NULL AND EXISTS(SELECT FROM km.backups b WHERE b.id=r.safety_id AND b.erased_at IS NULL)
     AND NOT EXISTS(SELECT FROM km.company_restores n WHERE n.tenant_id=r.tenant_id AND n.done_at>r.done_at) undoable
   FROM km.company_restores r JOIN km.maintenance_jobs j ON j.id=r.id JOIN km.organizations o ON o.tenant_id=r.tenant_id
   ORDER BY j.created_at DESC LIMIT 20) x));
$$;
REVOKE ALL ON FUNCTION km.control_restore_preview(uuid,uuid),km.control_restore_request(uuid,uuid,text,uuid),
 km.control_restores() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_restore_preview(uuid,uuid),km.control_restore_request(uuid,uuid,text,uuid),
 km.control_restores() TO km_app;
