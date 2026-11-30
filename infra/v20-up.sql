ALTER TABLE km.conversation_exports
 ADD COLUMN state text NOT NULL DEFAULT 'accepted' CHECK(state IN ('accepted','running','ready','error')),
 ADD COLUMN lease_until timestamptz,
 ADD COLUMN fence uuid,
 ADD COLUMN ciphertext text;
CREATE INDEX ON km.conversation_exports(tenant_id,created_at);
CREATE INDEX ON km.conversation_attachments(tenant_id,expires_at);
