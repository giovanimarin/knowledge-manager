ALTER TABLE km.channel_inbox
 ADD COLUMN state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','done','denied','dead')),
 ADD COLUMN attempts integer NOT NULL DEFAULT 0,
 ADD COLUMN due_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 ADD COLUMN finished_at timestamptz;
CREATE INDEX channel_inbox_due ON km.channel_inbox(tenant_id,due_at)
 WHERE state='pending';

CREATE TABLE km.channel_outbox (
 tenant_id uuid NOT NULL, id uuid NOT NULL, installation_id uuid NOT NULL,
 provider_event_id text NOT NULL, generation integer NOT NULL,
 link_id uuid NOT NULL, destination text NOT NULL, payload text NOT NULL,
 expires_at timestamptz NOT NULL,
 state text NOT NULL DEFAULT 'pending' CHECK(state IN ('pending','sent','denied','dead','uncertain')),
 attempts integer NOT NULL DEFAULT 0,
 due_at timestamptz NOT NULL DEFAULT clock_timestamp(), finished_at timestamptz,
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,installation_id,provider_event_id),
 FOREIGN KEY(tenant_id,installation_id,provider_event_id)
   REFERENCES km.channel_inbox(tenant_id,installation_id,provider_event_id),
 FOREIGN KEY(tenant_id,link_id) REFERENCES km.channel_links(tenant_id,id)
);
ALTER TABLE km.channel_outbox ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.channel_outbox FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.channel_outbox
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE,DELETE ON km.channel_outbox TO km_app;
CREATE INDEX channel_outbox_due ON km.channel_outbox(tenant_id,due_at)
 WHERE state='pending';
