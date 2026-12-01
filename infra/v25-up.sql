ALTER TABLE km.conversation_turns ADD COLUMN origin text NOT NULL DEFAULT 'web'
 CHECK (origin IN ('web','whatsapp','teams','slack'));
CREATE TABLE km.channel_threads (
 tenant_id uuid NOT NULL, installation_id uuid NOT NULL, link_id uuid NOT NULL,
 thread_id text NOT NULL, conversation_id uuid NOT NULL,
 PRIMARY KEY(tenant_id,installation_id,link_id,thread_id),
 FOREIGN KEY(tenant_id,installation_id) REFERENCES km.channel_installations(tenant_id,id),
 FOREIGN KEY(tenant_id,link_id) REFERENCES km.channel_links(tenant_id,id),
 FOREIGN KEY(tenant_id,conversation_id) REFERENCES km.conversations(tenant_id,id)
);
ALTER TABLE km.channel_threads ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.channel_threads FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.channel_threads
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE,DELETE ON km.channel_threads TO km_app;

CREATE TABLE km.channel_confirmations (
 tenant_id uuid NOT NULL, link_id uuid NOT NULL, proof_digest text NOT NULL,
 conversation_id uuid NOT NULL, expires_at timestamptz NOT NULL,
 PRIMARY KEY(tenant_id,link_id,proof_digest),
 FOREIGN KEY(tenant_id,link_id) REFERENCES km.channel_links(tenant_id,id),
 FOREIGN KEY(tenant_id,conversation_id) REFERENCES km.conversations(tenant_id,id)
);
ALTER TABLE km.channel_confirmations ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.channel_confirmations FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.channel_confirmations
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE,DELETE ON km.channel_confirmations TO km_app;

CREATE FUNCTION km.channel_due_tenants() RETURNS TABLE(tenant_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT work.tenant_id FROM (
    SELECT i.tenant_id,min(i.due_at) due_at FROM km.channel_inbox i
      WHERE i.state='pending' AND i.due_at<=clock_timestamp() GROUP BY i.tenant_id
    UNION ALL
    SELECT o.tenant_id,min(o.due_at) FROM km.channel_outbox o
      WHERE o.state='pending' AND o.due_at<=clock_timestamp() GROUP BY o.tenant_id
  ) work GROUP BY work.tenant_id ORDER BY min(work.due_at),work.tenant_id LIMIT 32;
$$;
REVOKE ALL ON FUNCTION km.channel_due_tenants() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.channel_due_tenants() TO km_app;
