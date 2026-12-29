-- Checks a backup in a separate place and gives back pages and files as drafts.

-- Every permanent removal leaves a record, whichever path it takes.
CREATE FUNCTION km.record_erasure() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO km.wiki_tombstones(tenant_id,id) VALUES(OLD.tenant_id,OLD.id) ON CONFLICT DO NOTHING;
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION km.record_erasure() FROM PUBLIC;
CREATE TRIGGER record_erasure AFTER DELETE ON km.wiki_pages FOR EACH ROW EXECUTE FUNCTION km.record_erasure();
CREATE TRIGGER record_erasure AFTER DELETE ON km.wiki_spaces FOR EACH ROW EXECUTE FUNCTION km.record_erasure();
CREATE TRIGGER record_erasure AFTER DELETE ON km.wiki_attachments FOR EACH ROW EXECUTE FUNCTION km.record_erasure();

-- What only one person reaches, with everything below it, whatever the grants.
CREATE TABLE km.private_resources (
 tenant_id uuid NOT NULL, id uuid NOT NULL, member_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,id) REFERENCES km.identity_resources ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,member_id) REFERENCES km.memberships(tenant_id,id)
);
CREATE TABLE km.recovery_catalogs (
 tenant_id uuid NOT NULL, id uuid NOT NULL, member_id uuid NOT NULL,
 backup_id uuid NOT NULL, taken_at timestamptz NOT NULL,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','ready','failed')),
 problem text CHECK(length(problem)<=40),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,member_id) REFERENCES km.memberships(tenant_id,id)
);
CREATE INDEX ON km.recovery_catalogs(tenant_id,member_id,created_at DESC);
-- Names only. Each reading applies the present permissions again.
CREATE TABLE km.recovery_items (
 tenant_id uuid NOT NULL, catalog_id uuid NOT NULL, page_id uuid NOT NULL,
 kind text NOT NULL CHECK(kind IN ('page','file')),
 title text NOT NULL, space_id uuid NOT NULL, space_title text NOT NULL, updated_at timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,catalog_id,page_id),
 FOREIGN KEY(tenant_id,catalog_id) REFERENCES km.recovery_catalogs ON DELETE CASCADE
);
CREATE TABLE km.recovery_copies (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(), member_id uuid NOT NULL,
 catalog_id uuid NOT NULL, backup_id uuid NOT NULL, taken_at timestamptz NOT NULL,
 source_page_id uuid NOT NULL, title text NOT NULL,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','extracted','done','failed')),
 problem text CHECK(length(problem)<=40),
 payload jsonb, uploaded boolean NOT NULL DEFAULT false, files uuid[] NOT NULL DEFAULT '{}', copy_page_id uuid, private boolean NOT NULL DEFAULT false,
 changed_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,id),
 -- The same item of the same backup is one copy for whoever asked.
 UNIQUE(tenant_id,member_id,backup_id,source_page_id),
 FOREIGN KEY(tenant_id,member_id) REFERENCES km.memberships(tenant_id,id),
 CHECK((state='extracted')=(payload IS NOT NULL))
);
DO $$
DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['private_resources','recovery_catalogs','recovery_items','recovery_copies'] LOOP
  EXECUTE format('ALTER TABLE km.%I ENABLE ROW LEVEL SECURITY',relation);
  EXECUTE format('ALTER TABLE km.%I FORCE ROW LEVEL SECURITY',relation);
  EXECUTE format('CREATE POLICY tenant_scope ON km.%I USING (tenant_id=nullif(current_setting(''km.tenant_id'',true),'''')::uuid)',relation);
  EXECUTE format('CREATE POLICY control_migration_owner ON km.%I TO km_migrate USING (true) WITH CHECK (true)',relation);
 END LOOP;
END $$;
GRANT SELECT,INSERT ON km.private_resources TO km_app;
GRANT SELECT,INSERT ON km.recovery_catalogs TO km_app;
GRANT SELECT ON km.recovery_items TO km_app;
GRANT SELECT,INSERT,UPDATE ON km.recovery_copies TO km_app;
GRANT UPDATE(state,problem),DELETE ON km.recovery_catalogs TO km_maintenance;
GRANT INSERT ON km.recovery_items TO km_maintenance;
GRANT UPDATE(state,problem,payload,changed_at) ON km.recovery_copies TO km_maintenance;

ALTER TABLE km.maintenance_jobs DROP CONSTRAINT maintenance_jobs_kind_check;
ALTER TABLE km.maintenance_jobs ADD CONSTRAINT maintenance_jobs_kind_check
  CHECK(kind IN ('backup','test','catalog','recover')),
 DROP CONSTRAINT maintenance_jobs_origin_check;
ALTER TABLE km.maintenance_jobs ADD CONSTRAINT maintenance_jobs_origin_check
  CHECK(origin IN ('manual','command','schedule','company')),
 ADD COLUMN backup_id uuid REFERENCES km.backups(id),
 ADD COLUMN tenant_id uuid REFERENCES km.organizations,
 ADD COLUMN catalog_id uuid,
 ADD CHECK((kind='backup')=(backup_id IS NULL)),
 ADD CHECK((kind IN ('catalog','recover'))=(tenant_id IS NOT NULL AND catalog_id IS NOT NULL));
CREATE UNIQUE INDEX maintenance_one_test ON km.maintenance_jobs(backup_id) WHERE kind='test' AND state IN ('queued','running');
ALTER TABLE km.backups ADD COLUMN tested_at timestamptz, ADD COLUMN test_problem text CHECK(length(test_problem)<=40);
GRANT UPDATE(tested_at,test_problem) ON km.backups TO km_maintenance;

CREATE FUNCTION km.control_backup_test(backup uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE job uuid;
BEGIN
 INSERT INTO km.maintenance_jobs(kind,origin,backup_id)
  SELECT 'test','manual',id FROM km.backups WHERE id=backup AND erased_at IS NULL
  ON CONFLICT(backup_id) WHERE kind='test' AND state IN ('queued','running') DO NOTHING RETURNING id INTO job;
 IF job IS NULL THEN
  SELECT id INTO job FROM km.maintenance_jobs WHERE kind='test' AND backup_id=backup AND state IN ('queued','running');
 END IF;
 RETURN job;
END $$;

-- An administrator sees the dates of the backups and nothing else about them.
CREATE FUNCTION km.recovery_backups() RETURNS TABLE(id uuid,taken_at timestamptz)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT b.id,b.taken_at FROM km.backups b WHERE b.erased_at IS NULL ORDER BY b.taken_at DESC LIMIT 100;
$$;
-- The work of the present organization only.
CREATE FUNCTION km.request_recovery(wanted text, catalog uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF wanted NOT IN ('catalog','recover') THEN RETURN false; END IF;
 -- One that has not started does it. The lock keeps it from starting before
 -- what it must do is saved.
 PERFORM FROM km.maintenance_jobs j WHERE j.catalog_id=catalog AND j.kind=wanted AND j.state='queued'
  AND j.tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid FOR UPDATE;
 IF FOUND THEN RETURN true; END IF;
 INSERT INTO km.maintenance_jobs(kind,origin,backup_id,tenant_id,catalog_id)
  SELECT wanted,'company',b.id,c.tenant_id,c.id FROM km.recovery_catalogs c
   JOIN km.backups b ON b.id=c.backup_id AND b.erased_at IS NULL
  WHERE c.id=catalog AND c.tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid;
 RETURN FOUND;
END $$;
-- Files sent as knowledge, and their recovered copies, stay out of the default
-- limit of the attachments. What is attached to the same page later counts.
CREATE FUNCTION km.counted_attachment(tenant uuid, page uuid, file uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT EXISTS(SELECT FROM km.wiki_pages w WHERE w.tenant_id=tenant AND w.id=page AND w.source_id IS NULL)
  AND NOT EXISTS(SELECT FROM km.recovery_copies c WHERE c.tenant_id=tenant AND c.copy_page_id=page AND file=ANY(c.files));
$$;
CREATE FUNCTION km.recovery_service() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT coalesce((SELECT seen_at>now()-interval '60 seconds' FROM km.maintenance_settings),false);
$$;
CREATE FUNCTION km.recovery_waiting() RETURNS TABLE(tenant_id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT DISTINCT c.tenant_id FROM km.recovery_copies c WHERE c.state='extracted';
$$;

-- As before, and never one that waits to be opened.
CREATE OR REPLACE FUNCTION km.expired_backups() RETURNS TABLE(id uuid)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH stored AS (
  SELECT b.id,b.taken_at,b.taken_at AT TIME ZONE s.schedule_zone AS moment,s.keep_daily,s.keep_weekly
  FROM km.backups b CROSS JOIN km.maintenance_settings s
  WHERE s.schedule_enabled AND b.erased_at IS NULL AND NOT b.keep
 ), ranked AS (
  SELECT stored.*,
   row_number() OVER (PARTITION BY moment::date ORDER BY taken_at DESC) AS in_day,
   dense_rank() OVER (ORDER BY moment::date DESC) AS day_rank,
   row_number() OVER (PARTITION BY date_trunc('week',moment) ORDER BY taken_at DESC) AS in_week,
   dense_rank() OVER (ORDER BY date_trunc('week',moment) DESC) AS week_rank
  FROM stored)
 SELECT ranked.id FROM ranked
 WHERE NOT (in_day=1 AND day_rank<=keep_daily) AND NOT (in_week=1 AND week_rank<=keep_weekly)
  AND NOT EXISTS(SELECT FROM km.maintenance_jobs j WHERE j.backup_id=ranked.id AND j.state IN ('queued','running'));
$$;

CREATE OR REPLACE FUNCTION km.control_backup_overview() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
  'service',coalesce(s.seen_at>now()-interval '60 seconds',false) AND s.installation_recipient IS NOT NULL,
  'key',CASE WHEN s.recovery_recipient IS NOT NULL THEN 'ready' ELSE 'missing' END,
  'pending',s.pending_recipient IS NOT NULL,
  'location',s.location,
  'schedule',jsonb_build_object('enabled',s.schedule_enabled,'every',s.schedule_every,
   'weekday',s.schedule_weekday,'at',to_char(s.schedule_at,'HH24:MI'),'zone',s.schedule_zone,
   'daily',s.keep_daily,'weekly',s.keep_weekly,'next',s.next_run_at),
  'last_success',(SELECT max(verified_at) FROM km.backups),
  'job',(SELECT to_jsonb(j) FROM (SELECT id,state,stage,done,total,problem,origin,created_at,started_at,finished_at
    FROM km.maintenance_jobs WHERE kind='backup' ORDER BY created_at DESC LIMIT 1) j),
  'tests',(SELECT coalesce(jsonb_agg(to_jsonb(t)),'[]') FROM (SELECT backup_id,state,stage,done,total
    FROM km.maintenance_jobs WHERE kind='test' AND state IN ('queued','running')) t),
  'backups',(SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.taken_at DESC),'[]') FROM (SELECT
    b.id,b.taken_at,b.verified_at,b.size_bytes,b.duration_ms,b.keep,b.tested_at,b.test_problem,j.origin
    FROM km.backups b JOIN km.maintenance_jobs j ON j.id=b.id WHERE b.erased_at IS NULL
    ORDER BY b.taken_at DESC LIMIT 200) b))
 FROM km.maintenance_settings s;
$$;

REVOKE ALL ON FUNCTION km.control_backup_test(uuid),km.recovery_backups(),km.request_recovery(text,uuid),
 km.recovery_waiting(),km.recovery_service(),km.counted_attachment(uuid,uuid,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_backup_test(uuid),km.recovery_backups(),km.request_recovery(text,uuid),
 km.recovery_waiting(),km.recovery_service(),km.counted_attachment(uuid,uuid,uuid) TO km_app;
