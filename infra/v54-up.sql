-- Backups asked for on the screen and made by the maintenance service. These
-- tables belong to the installation, not to an organization, and hold no content.
CREATE TABLE km.maintenance_settings (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 -- Public halves of the two keys that open a backup. The private half of the
 -- first stays in a folder of this machine. The second one is with the operator.
 installation_recipient text CHECK(installation_recipient ~ '^age1[a-z0-9]{50,70}$'),
 recovery_recipient text CHECK(recovery_recipient ~ '^age1[a-z0-9]{50,70}$'),
 pending_recipient text CHECK(pending_recipient ~ '^age1[a-z0-9]{50,70}$'),
 location text CHECK(length(location)<=500),
 seen_at timestamptz
);
INSERT INTO km.maintenance_settings DEFAULT VALUES;

CREATE TABLE km.maintenance_jobs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 kind text NOT NULL CHECK(kind IN ('backup')),
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','done','failed')),
 stage text CHECK(length(stage)<=40),
 done bigint NOT NULL DEFAULT 0,
 total bigint NOT NULL DEFAULT 0,
 problem text CHECK(length(problem)<=40),
 origin text NOT NULL CHECK(origin IN ('manual','command')),
 attempts integer NOT NULL DEFAULT 0,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 started_at timestamptz,
 finished_at timestamptz,
 CHECK((state IN ('done','failed'))=(finished_at IS NOT NULL)),
 CHECK((state='failed')=(problem IS NOT NULL))
);
-- Two requests at the same time become one.
CREATE UNIQUE INDEX maintenance_one_backup ON km.maintenance_jobs(kind)
 WHERE kind='backup' AND state IN ('queued','running');
CREATE INDEX ON km.maintenance_jobs(created_at);

-- Only what was written whole and read back is listed here.
CREATE TABLE km.backups (
 id uuid PRIMARY KEY REFERENCES km.maintenance_jobs(id),
 taken_at timestamptz NOT NULL,
 verified_at timestamptz NOT NULL,
 size_bytes bigint NOT NULL CHECK(size_bytes>0),
 objects bigint NOT NULL CHECK(objects>=0),
 migration integer NOT NULL,
 duration_ms bigint NOT NULL CHECK(duration_ms>=0)
);
GRANT INSERT,UPDATE ON km.maintenance_jobs TO km_maintenance;
GRANT INSERT ON km.backups TO km_maintenance;
GRANT UPDATE(installation_recipient,location,seen_at) ON km.maintenance_settings TO km_maintenance;

CREATE FUNCTION km.control_backup_overview() RETURNS jsonb
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
  'service',coalesce(s.seen_at>now()-interval '60 seconds',false) AND s.installation_recipient IS NOT NULL,
  'key',CASE WHEN s.recovery_recipient IS NOT NULL THEN 'ready' ELSE 'missing' END,
  'pending',s.pending_recipient IS NOT NULL,
  'location',s.location,
  'job',(SELECT to_jsonb(j) FROM (SELECT id,state,stage,done,total,problem,origin,created_at,started_at,finished_at
    FROM km.maintenance_jobs WHERE kind='backup' ORDER BY created_at DESC LIMIT 1) j),
  'backups',(SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.taken_at DESC),'[]') FROM (SELECT
    b.id,b.taken_at,b.verified_at,b.size_bytes,b.duration_ms,j.origin
    FROM km.backups b JOIN km.maintenance_jobs j USING(id) ORDER BY b.taken_at DESC LIMIT 200) b))
 FROM km.maintenance_settings s;
$$;

-- The key is shown once and only its public half is kept. It counts after the
-- operator proves that it was saved.
CREATE FUNCTION km.control_backup_key(recipient text, confirm boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF recipient !~ '^age1[a-z0-9]{50,70}$' THEN RETURN false; END IF;
 IF confirm THEN
  UPDATE km.maintenance_settings SET recovery_recipient=pending_recipient,pending_recipient=NULL
   WHERE pending_recipient=recipient;
  RETURN FOUND;
 END IF;
 UPDATE km.maintenance_settings SET pending_recipient=recipient;
 RETURN true;
END $$;

-- Returns the request under way when there is one. Null without a key.
CREATE FUNCTION km.control_backup_request(wanted_by text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE job uuid;
BEGIN
 IF NOT EXISTS(SELECT FROM km.maintenance_settings WHERE recovery_recipient IS NOT NULL) THEN RETURN NULL; END IF;
 INSERT INTO km.maintenance_jobs(kind,origin) VALUES('backup',wanted_by)
  ON CONFLICT(kind) WHERE kind='backup' AND state IN ('queued','running') DO NOTHING RETURNING id INTO job;
 IF job IS NULL THEN
  SELECT id INTO job FROM km.maintenance_jobs WHERE kind='backup' AND state IN ('queued','running');
 END IF;
 RETURN job;
END $$;
REVOKE ALL ON FUNCTION km.control_backup_overview(),km.control_backup_key(text,boolean),
 km.control_backup_request(text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_backup_overview(),km.control_backup_key(text,boolean),
 km.control_backup_request(text) TO km_app;
