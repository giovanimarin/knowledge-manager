CREATE TABLE km.channel_installations (
 tenant_id uuid NOT NULL REFERENCES km.organizations(tenant_id),
 id uuid NOT NULL, provider text NOT NULL CHECK (provider IN ('whatsapp','teams','slack')),
 name text NOT NULL, credential text NOT NULL, generation integer NOT NULL DEFAULT 1,
 active boolean NOT NULL DEFAULT false, link_days integer NOT NULL CHECK(link_days BETWEEN 1 AND 30),
 PRIMARY KEY(tenant_id,id)
);
CREATE TABLE km.channel_links (
 tenant_id uuid NOT NULL, id uuid NOT NULL, installation_id uuid NOT NULL, member_id uuid NOT NULL,
 proof_digest text NOT NULL, proof_until timestamptz NOT NULL,
 provider_subject text, expires_at timestamptz, revoked_at timestamptz,
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,installation_id) REFERENCES km.channel_installations(tenant_id,id),
 FOREIGN KEY(tenant_id,member_id) REFERENCES km.memberships(tenant_id,id)
);
CREATE UNIQUE INDEX channel_link_subject ON km.channel_links(tenant_id,installation_id,provider_subject)
 WHERE revoked_at IS NULL AND provider_subject IS NOT NULL;
CREATE TABLE km.channel_inbox (
 tenant_id uuid NOT NULL, installation_id uuid NOT NULL, provider_event_id text NOT NULL,
 generation integer NOT NULL, payload text NOT NULL, received_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,installation_id,provider_event_id),
 FOREIGN KEY(tenant_id,installation_id) REFERENCES km.channel_installations(tenant_id,id)
);
CREATE TABLE km.notification_preferences (
 tenant_id uuid NOT NULL, member_id uuid NOT NULL, category text NOT NULL,
 enabled boolean NOT NULL, cadence text NOT NULL CHECK(cadence IN ('immediate','daily','weekly')),
 PRIMARY KEY(tenant_id,member_id,category),
 FOREIGN KEY(tenant_id,member_id) REFERENCES km.memberships(tenant_id,id)
);
CREATE TABLE km.channel_notifications (
 tenant_id uuid NOT NULL, id uuid NOT NULL, member_id uuid NOT NULL, event_key text NOT NULL,
 category text NOT NULL, critical boolean NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
 read_at timestamptz,
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,member_id,event_key),
 FOREIGN KEY(tenant_id,member_id) REFERENCES km.memberships(tenant_id,id)
);
DO $$
DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['channel_installations','channel_links','channel_inbox','notification_preferences','channel_notifications'] LOOP
  EXECUTE format('ALTER TABLE km.%I ENABLE ROW LEVEL SECURITY',relation);
  EXECUTE format('ALTER TABLE km.%I FORCE ROW LEVEL SECURITY',relation);
  EXECUTE format('CREATE POLICY tenant_scope ON km.%I USING (tenant_id=nullif(current_setting(''km.tenant_id'',true),'''')::uuid)',relation);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON km.%I TO km_app',relation);
 END LOOP;
END $$;
