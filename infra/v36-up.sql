CREATE TABLE km.teams_routes (
 tenant_id uuid NOT NULL, installation_id uuid NOT NULL, generation integer NOT NULL,
 sender_ref text NOT NULL, conversation_id text NOT NULL, bot_id text NOT NULL,
 activity_id text NOT NULL, observed_at timestamptz NOT NULL, revoked boolean NOT NULL,
 PRIMARY KEY(tenant_id,installation_id,sender_ref),
 FOREIGN KEY(tenant_id,installation_id) REFERENCES km.channel_installations(tenant_id,id) ON DELETE CASCADE
);
ALTER TABLE km.teams_routes ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.teams_routes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.teams_routes USING
 (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT,UPDATE ON km.teams_routes TO km_app;
