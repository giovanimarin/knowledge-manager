CREATE OR REPLACE FUNCTION km.channel_due_tenants() RETURNS TABLE(tenant_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT work.tenant_id FROM (
    SELECT i.tenant_id,min(i.due_at) due_at FROM km.channel_inbox i
      WHERE i.state='pending' AND i.due_at<=clock_timestamp() GROUP BY i.tenant_id
    UNION ALL
    SELECT o.tenant_id,min(o.due_at) FROM km.channel_outbox o
      WHERE (o.state='pending' AND o.due_at<=clock_timestamp())
         OR (o.state='sending' AND o.send_until<=clock_timestamp()) GROUP BY o.tenant_id
    UNION ALL
    SELECT n.tenant_id,min(n.available_at) FROM km.channel_notifications n
      JOIN km.channel_notification_targets t USING (tenant_id,member_id,category)
      JOIN km.notification_preferences p USING (tenant_id,member_id,category)
      JOIN km.channel_links l ON (l.tenant_id,l.id)=(t.tenant_id,t.link_id)
      JOIN km.channel_installations i ON (i.tenant_id,i.id)=(l.tenant_id,l.installation_id)
      WHERE (n.critical OR p.enabled) AND NOT n.queued_externally AND n.read_at IS NULL AND n.available_at<=clock_timestamp()
        AND l.member_id=n.member_id AND l.revoked_at IS NULL AND l.expires_at>clock_timestamp()
        AND l.provider_subject IS NOT NULL AND i.active
      GROUP BY n.tenant_id
    UNION ALL
    SELECT i.tenant_id,min(i.received_at) FROM km.channel_inbox i
      WHERE i.payload<>'' AND i.received_at<=clock_timestamp()-interval '24 hours' GROUP BY i.tenant_id
    UNION ALL
    SELECT o.tenant_id,min(o.expires_at) FROM km.channel_outbox o
      WHERE o.payload<>'' AND o.state<>'sending' AND o.expires_at<=clock_timestamp() GROUP BY o.tenant_id
  ) work GROUP BY work.tenant_id ORDER BY min(work.due_at),work.tenant_id LIMIT 32;
$$;

ALTER TABLE km.notification_preferences
 ADD COLUMN schedule_zone text NOT NULL DEFAULT 'UTC',
 ADD COLUMN schedule_hour smallint NOT NULL DEFAULT 0 CHECK(schedule_hour BETWEEN 0 AND 23),
 ADD COLUMN schedule_weekday smallint NOT NULL DEFAULT 1 CHECK(schedule_weekday BETWEEN 1 AND 7);

CREATE FUNCTION km.channel_notice_due(
 current_at timestamptz, cadence text, zone text, hour smallint, weekday smallint
) RETURNS timestamptz LANGUAGE sql STABLE SET search_path=pg_catalog,pg_temp AS $$
  WITH local_clock AS (SELECT current_at AT TIME ZONE zone at_local),
  cutoff AS (
    SELECT at_local, CASE WHEN cadence='daily' THEN date_trunc('day',at_local)+make_interval(hours=>hour)
      ELSE date_trunc('week',at_local)+make_interval(days=>weekday-1,hours=>hour) END planned
      FROM local_clock
  )
  SELECT (CASE WHEN planned>at_local THEN planned
    WHEN cadence='daily' THEN planned+interval '1 day'
    ELSE planned+interval '7 days' END) AT TIME ZONE zone FROM cutoff;
$$;
REVOKE ALL ON FUNCTION km.channel_notice_due(timestamptz,text,text,smallint,smallint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.channel_notice_due(timestamptz,text,text,smallint,smallint) TO km_app;

CREATE OR REPLACE FUNCTION km.record_channel_notice(
 org uuid, recipient uuid, event text, topic text, mandatory boolean, resource uuid
) RETURNS void LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO km.channel_notifications(tenant_id,id,member_id,event_key,category,critical,cadence,available_at,resource_id)
 SELECT m.tenant_id,gen_random_uuid(),m.id,event,topic,mandatory,
   CASE WHEN mandatory THEN 'immediate' ELSE coalesce(p.cadence,'immediate') END,
   CASE WHEN mandatory THEN clock_timestamp()
     WHEN p.cadence IN ('daily','weekly') THEN km.channel_notice_due(
       clock_timestamp(),p.cadence,p.schedule_zone,p.schedule_hour,p.schedule_weekday)
     ELSE clock_timestamp() END,resource
 FROM km.memberships m LEFT JOIN km.notification_preferences p
   ON (p.tenant_id,p.member_id,p.category)=(m.tenant_id,m.id,topic)
 WHERE m.tenant_id=org AND m.id=recipient AND m.state='active'
   AND (m.guest_until IS NULL OR m.guest_until>clock_timestamp()) AND (mandatory OR coalesce(p.enabled,true))
 ON CONFLICT(tenant_id,member_id,event_key) DO NOTHING;
$$;
