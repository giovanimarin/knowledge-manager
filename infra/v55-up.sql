-- When backups are made by themselves, how many stay and who hears of a failure.
ALTER TABLE km.maintenance_settings
 ADD COLUMN schedule_enabled boolean NOT NULL DEFAULT false,
 ADD COLUMN schedule_every text NOT NULL DEFAULT 'day' CHECK(schedule_every IN ('day','week')),
 ADD COLUMN schedule_weekday integer NOT NULL DEFAULT 7 CHECK(schedule_weekday BETWEEN 1 AND 7),
 ADD COLUMN schedule_at time NOT NULL DEFAULT '03:00',
 ADD COLUMN schedule_zone text NOT NULL DEFAULT 'America/Sao_Paulo' CHECK(length(schedule_zone)<=64),
 ADD COLUMN keep_daily integer NOT NULL DEFAULT 7 CHECK(keep_daily BETWEEN 1 AND 60),
 ADD COLUMN keep_weekly integer NOT NULL DEFAULT 4 CHECK(keep_weekly BETWEEN 0 AND 52),
 ADD COLUMN next_run_at timestamptz,
 ADD COLUMN scheduled_since timestamptz,
 ADD CHECK(NOT schedule_enabled OR (next_run_at IS NOT NULL AND scheduled_since IS NOT NULL));
ALTER TABLE km.maintenance_jobs DROP CONSTRAINT maintenance_jobs_origin_check;
ALTER TABLE km.maintenance_jobs ADD CONSTRAINT maintenance_jobs_origin_check
 CHECK(origin IN ('manual','command','schedule'));
ALTER TABLE km.backups ADD COLUMN keep boolean NOT NULL DEFAULT false,
 ADD COLUMN erased_at timestamptz;
GRANT UPDATE(erased_at) ON km.backups TO km_maintenance;

-- Opens one download, once, for a minute, while the session that asked for it
-- is valid. Only the digest is stored.
CREATE TABLE km.backup_downloads (
 token_hash text PRIMARY KEY CHECK(token_hash ~ '^[a-f0-9]{64}$'),
 backup_id uuid NOT NULL REFERENCES km.backups(id) ON DELETE CASCADE,
 tenant_id uuid NOT NULL,
 session_id uuid NOT NULL,
 expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '1 minute'
);

CREATE FUNCTION km.next_backup(every text, weekday integer, at time, zone text, after timestamptz)
RETURNS timestamptz LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
 SELECT min(candidate) FROM (
  SELECT ((after AT TIME ZONE zone)::date+days+at) AT TIME ZONE zone candidate,
   extract(isodow FROM (after AT TIME ZONE zone)::date+days) dow
  FROM generate_series(0,8) days) c
 WHERE candidate>after AND (every='day' OR dow=weekday);
$$;

-- False without a recovery key or with a time zone that does not exist.
CREATE FUNCTION km.control_backup_schedule(
 enabled boolean, every text, weekday integer, at time, zone text, daily integer, weekly integer
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM pg_timezone_names WHERE name=zone) THEN RETURN false; END IF;
 UPDATE km.maintenance_settings SET schedule_enabled=enabled,schedule_every=every,
  schedule_weekday=weekday,schedule_at=at,schedule_zone=zone,keep_daily=daily,keep_weekly=weekly,
  next_run_at=CASE WHEN enabled THEN km.next_backup(every,weekday,at,zone,clock_timestamp()) END,
  scheduled_since=CASE WHEN enabled THEN CASE
   -- Another hour or frequency starts to count from now.
   WHEN schedule_enabled AND (schedule_every,schedule_weekday,schedule_at,schedule_zone)
    IS NOT DISTINCT FROM (every,weekday,at,zone) THEN scheduled_since ELSE clock_timestamp() END END
 WHERE NOT enabled OR recovery_recipient IS NOT NULL;
 RETURN FOUND;
END $$;

-- Asks for the backup whose time has come. After a long stop it asks for one,
-- not for each time that was missed. Whoever comes second finds the next time.
CREATE FUNCTION km.maintenance_due() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE km.maintenance_settings SET next_run_at=
   km.next_backup(schedule_every,schedule_weekday,schedule_at,schedule_zone,clock_timestamp())
  WHERE schedule_enabled AND next_run_at<=clock_timestamp();
 IF NOT FOUND THEN RETURN false; END IF;
 RETURN km.control_backup_request('schedule') IS NOT NULL;
END $$;

-- Copies the rule no longer keeps. The days and weeks counted are those with a
-- good copy, so failures never use up the last ones.
CREATE FUNCTION km.expired_backups() RETURNS TABLE(id uuid)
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
 WHERE NOT (in_day=1 AND day_rank<=keep_daily) AND NOT (in_week=1 AND week_rank<=keep_weekly);
$$;

CREATE FUNCTION km.control_backup_keep(backup uuid, wanted boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE km.backups SET keep=wanted WHERE id=backup AND erased_at IS NULL;
 RETURN FOUND;
END $$;

CREATE FUNCTION km.control_backup_ticket(backup uuid, digest text, org uuid, session uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 DELETE FROM km.backup_downloads WHERE expires_at<clock_timestamp();
 INSERT INTO km.backup_downloads(token_hash,backup_id,tenant_id,session_id)
  SELECT digest,id,org,session FROM km.backups WHERE id=backup AND erased_at IS NULL;
 RETURN FOUND;
END $$;
CREATE FUNCTION km.use_backup_ticket(digest text) RETURNS TABLE(backup uuid,taken_at timestamptz)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH used AS (DELETE FROM km.backup_downloads WHERE token_hash=digest RETURNING *)
 SELECT b.id,b.taken_at FROM used JOIN km.backups b ON b.id=used.backup_id
  JOIN km.session_families s ON (s.tenant_id,s.id)=(used.tenant_id,used.session_id)
   AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp() AND s.step_until>clock_timestamp()
  JOIN km.memberships m ON (m.tenant_id,m.id)=(s.tenant_id,s.member_id) AND m.state='active'
  JOIN km.organizations o ON o.tenant_id=s.tenant_id AND o.state='active'
  WHERE used.expires_at>clock_timestamp() AND b.erased_at IS NULL;
$$;

-- What the operators should hear of. Each key is told once.
-- One hour of tolerance, so a copy a little slower than the one of the day
-- before is not reported as missing.
CREATE FUNCTION km.control_backup_alerts() RETURNS TABLE(event text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT 'backup-failed:'||last.id FROM (SELECT id,state FROM km.maintenance_jobs
   WHERE kind='backup' AND finished_at>clock_timestamp()-interval '7 days'
   ORDER BY finished_at DESC LIMIT 1) last WHERE last.state='failed'
 UNION ALL
 SELECT 'backup-late:'||(clock_timestamp() AT TIME ZONE s.schedule_zone)::date FROM km.maintenance_settings s
  WHERE s.schedule_enabled
   AND greatest(s.scheduled_since,(SELECT max(verified_at) FROM km.backups))
    <clock_timestamp()-CASE s.schedule_every WHEN 'day' THEN interval '25 hours' ELSE interval '169 hours' END
   AND NOT EXISTS(SELECT FROM km.maintenance_jobs WHERE kind='backup' AND state IN ('queued','running')
     AND created_at>clock_timestamp()-interval '6 hours');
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
  'backups',(SELECT coalesce(jsonb_agg(to_jsonb(b) ORDER BY b.taken_at DESC),'[]') FROM (SELECT
    b.id,b.taken_at,b.verified_at,b.size_bytes,b.duration_ms,b.keep,j.origin
    FROM km.backups b JOIN km.maintenance_jobs j USING(id) WHERE b.erased_at IS NULL
    ORDER BY b.taken_at DESC LIMIT 200) b))
 FROM km.maintenance_settings s;
$$;

REVOKE ALL ON FUNCTION km.next_backup(text,integer,time,text,timestamptz),
 km.control_backup_schedule(boolean,text,integer,time,text,integer,integer),km.maintenance_due(),
 km.expired_backups(),km.control_backup_keep(uuid,boolean),km.control_backup_ticket(uuid,text,uuid,uuid),
 km.use_backup_ticket(text),km.control_backup_alerts() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_backup_schedule(boolean,text,integer,time,text,integer,integer),
 km.control_backup_keep(uuid,boolean),km.control_backup_ticket(uuid,text,uuid,uuid),
 km.use_backup_ticket(text),km.control_backup_alerts() TO km_app;
GRANT EXECUTE ON FUNCTION km.maintenance_due(),km.expired_backups() TO km_maintenance;
