CREATE TABLE km.conversations (
 tenant_id uuid NOT NULL, id uuid NOT NULL, owner_id uuid NOT NULL,
 title text NOT NULL, favorite boolean NOT NULL DEFAULT false,
 archived boolean NOT NULL DEFAULT false, deleted_at timestamptz,
 classification text NOT NULL DEFAULT 'restricted' CHECK(classification IN ('internal','confidential','restricted')),
 updated_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,owner_id) REFERENCES km.memberships(tenant_id,id)
);
CREATE INDEX ON km.conversations(tenant_id,owner_id,updated_at DESC) WHERE deleted_at IS NULL;
CREATE TABLE km.conversation_turns (
 tenant_id uuid NOT NULL, id uuid NOT NULL, conversation_id uuid NOT NULL,
 parent_id uuid, request_id uuid NOT NULL, request_hash text NOT NULL, payload jsonb NOT NULL,
 state text NOT NULL DEFAULT 'queued' CHECK(state IN ('queued','running','completed','cancelled','error')),
 fence uuid, lease_until timestamptz, result jsonb, feedback text CHECK(feedback IN ('helpful','unhelpful')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,conversation_id,id), UNIQUE(tenant_id,conversation_id,request_id),
 FOREIGN KEY(tenant_id,conversation_id) REFERENCES km.conversations(tenant_id,id),
 FOREIGN KEY(tenant_id,conversation_id,parent_id) REFERENCES km.conversation_turns(tenant_id,conversation_id,id)
);
CREATE TABLE km.conversation_attachments (
 tenant_id uuid NOT NULL, id uuid NOT NULL, conversation_id uuid NOT NULL,
 filename text NOT NULL, content_type text NOT NULL, text_content text NOT NULL,
 expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '24 hours',
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,conversation_id) REFERENCES km.conversations(tenant_id,id)
);
CREATE TABLE km.conversation_shares (
 tenant_id uuid NOT NULL, id uuid NOT NULL, conversation_id uuid NOT NULL, recipient_id uuid NOT NULL,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(), revoked_at timestamptz,
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,conversation_id) REFERENCES km.conversations(tenant_id,id),
 FOREIGN KEY(tenant_id,recipient_id) REFERENCES km.memberships(tenant_id,id)
);
CREATE INDEX ON km.conversation_shares(tenant_id,recipient_id,conversation_id) WHERE revoked_at IS NULL;
CREATE TABLE km.conversation_exports (
 tenant_id uuid NOT NULL, id uuid NOT NULL, conversation_id uuid NOT NULL, requester_id uuid NOT NULL,
 format text NOT NULL CHECK(format IN ('markdown','pdf')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,conversation_id) REFERENCES km.conversations(tenant_id,id),
 FOREIGN KEY(tenant_id,requester_id) REFERENCES km.memberships(tenant_id,id)
);
DO $$
DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['conversations','conversation_turns','conversation_attachments','conversation_shares','conversation_exports'] LOOP
  EXECUTE format('ALTER TABLE km.%I ENABLE ROW LEVEL SECURITY',relation);
  EXECUTE format('ALTER TABLE km.%I FORCE ROW LEVEL SECURITY',relation);
  EXECUTE format('CREATE POLICY tenant_scope ON km.%I USING (tenant_id=nullif(current_setting(''km.tenant_id'',true),'''')::uuid)',relation);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON km.%I TO km_app',relation);
 END LOOP;
END $$;
