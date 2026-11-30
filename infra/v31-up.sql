ALTER TABLE km.channel_installations ADD COLUMN distribution text NOT NULL DEFAULT 'public'
 CHECK(distribution IN ('public','link','blocked'));
ALTER TABLE km.channel_outbox
 DROP CONSTRAINT channel_outbox_state_check,
 ADD CHECK(state IN ('pending','sending','sent','denied','dead','uncertain')),
 ADD COLUMN send_fence uuid,
 ADD COLUMN send_until timestamptz;
CREATE INDEX channel_outbox_send_expiry ON km.channel_outbox(tenant_id,send_until)
 WHERE state='sending';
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
  ) work GROUP BY work.tenant_id ORDER BY min(work.due_at),work.tenant_id LIMIT 32;
$$;
CREATE TABLE km.notification_follows (
 tenant_id uuid NOT NULL, member_id uuid NOT NULL, page_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,member_id,page_id),
 FOREIGN KEY(tenant_id,member_id) REFERENCES km.memberships(tenant_id,id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,page_id) REFERENCES km.wiki_pages(tenant_id,id) ON DELETE CASCADE
);
ALTER TABLE km.notification_follows ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.notification_follows FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.notification_follows
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT,DELETE ON km.notification_follows TO km_app;
CREATE INDEX notification_follows_page ON km.notification_follows(tenant_id,page_id);

CREATE FUNCTION km.record_channel_notice(
 org uuid, recipient uuid, event text, topic text, mandatory boolean, resource uuid
) RETURNS void LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
 INSERT INTO km.channel_notifications(tenant_id,id,member_id,event_key,category,critical,cadence,available_at,resource_id)
 SELECT m.tenant_id,gen_random_uuid(),m.id,event,topic,mandatory,
   CASE WHEN mandatory THEN 'immediate' ELSE coalesce(p.cadence,'immediate') END,
   CASE WHEN mandatory THEN clock_timestamp()
     WHEN p.cadence='daily' THEN date_trunc('day',clock_timestamp(),'UTC')+interval '24 hours'
     WHEN p.cadence='weekly' THEN date_trunc('week',clock_timestamp(),'UTC')+interval '168 hours'
     ELSE clock_timestamp() END,resource
 FROM km.memberships m LEFT JOIN km.notification_preferences p
   ON (p.tenant_id,p.member_id,p.category)=(m.tenant_id,m.id,topic)
 WHERE m.tenant_id=org AND m.id=recipient AND m.state='active'
   AND (m.guest_until IS NULL OR m.guest_until>clock_timestamp()) AND (mandatory OR coalesce(p.enabled,true))
 ON CONFLICT(tenant_id,member_id,event_key) DO NOTHING;
$$;
REVOKE ALL ON FUNCTION km.record_channel_notice(uuid,uuid,text,text,boolean,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.record_channel_notice(uuid,uuid,text,text,boolean,uuid) TO km_app;

CREATE FUNCTION km.channel_publication_notice() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE recipient uuid;
BEGIN
 IF NEW.kind='review.due' AND NEW.target_id IS NOT NULL THEN
   PERFORM km.record_channel_notice(NEW.tenant_id,NEW.target_id,'review-due:'||NEW.publication_id,
       'review',false,NEW.page_id);
 ELSIF NEW.kind='published' AND NEW.publication_id IS NOT NULL THEN
   FOR recipient IN SELECT f.member_id FROM km.notification_follows f
    WHERE f.tenant_id=NEW.tenant_id AND f.page_id=NEW.page_id LOOP
     PERFORM km.record_channel_notice(NEW.tenant_id,recipient,'followed:'||NEW.publication_id,
         'followed',false,NEW.page_id);
   END LOOP;
 ELSIF NEW.kind='withdrawn' AND NEW.publication_id IS NOT NULL THEN
   SELECT coalesce(w.owner_id,p.published_by) INTO recipient
      FROM km.editor_publications p JOIN km.wiki_pages w ON (w.tenant_id,w.id)=(p.tenant_id,p.page_id)
      WHERE p.tenant_id=NEW.tenant_id AND p.id=NEW.publication_id AND p.expires_at<=clock_timestamp();
   IF recipient IS NOT NULL THEN
      PERFORM km.record_channel_notice(NEW.tenant_id,recipient,'expiration:'||NEW.publication_id,
          'expiration',false,NEW.page_id);
   END IF;
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER channel_publication_notice AFTER INSERT ON km.editor_outbox
 FOR EACH ROW EXECUTE FUNCTION km.channel_publication_notice();

CREATE FUNCTION km.channel_ingest_notice() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE recipient uuid;
BEGIN
 SELECT coalesce(w.owner_id,w.author_id) INTO recipient FROM km.wiki_pages w
   WHERE w.tenant_id=NEW.tenant_id AND w.id=NEW.page_id AND w.deleted_batch IS NULL;
 IF recipient IS NOT NULL THEN
   PERFORM km.record_channel_notice(NEW.tenant_id,recipient,'ingest-failure:'||NEW.id,
       'sync',false,NEW.page_id);
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER channel_ingest_notice AFTER UPDATE OF status ON km.ingest_jobs
 FOR EACH ROW WHEN (NEW.status='failed' AND OLD.status IS DISTINCT FROM NEW.status)
 EXECUTE FUNCTION km.channel_ingest_notice();

CREATE TABLE km.channel_contribution_proofs (
 tenant_id uuid NOT NULL, link_id uuid NOT NULL, proof_digest text NOT NULL,
 attachment_id uuid NOT NULL, space_id uuid NOT NULL, title text NOT NULL, expires_at timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,link_id,proof_digest),
 FOREIGN KEY(tenant_id,link_id) REFERENCES km.channel_links(tenant_id,id),
 FOREIGN KEY(tenant_id,attachment_id) REFERENCES km.conversation_attachments(tenant_id,id) ON DELETE CASCADE
);
ALTER TABLE km.channel_contribution_proofs ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.channel_contribution_proofs FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.channel_contribution_proofs
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT,DELETE ON km.channel_contribution_proofs TO km_app;

ALTER TABLE km.channel_outbox ADD COLUMN provider_status text
 CHECK(provider_status IN ('accepted','delivered','read','failed'));
CREATE TABLE km.channel_delivery_attempts (
 tenant_id uuid NOT NULL, delivery_id uuid NOT NULL, attempt integer NOT NULL,
 outcome text NOT NULL CHECK(outcome IN ('sent','denied','retry','uncertain','dead')),
 duration_ms integer NOT NULL CHECK(duration_ms>=0),
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,delivery_id,attempt),
 FOREIGN KEY(tenant_id,delivery_id) REFERENCES km.channel_outbox(tenant_id,id) ON DELETE CASCADE
);
ALTER TABLE km.channel_delivery_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.channel_delivery_attempts FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.channel_delivery_attempts
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON km.channel_delivery_attempts TO km_app;
