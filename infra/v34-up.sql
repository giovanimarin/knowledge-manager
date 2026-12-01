ALTER TABLE km.channel_inbox
 ADD COLUMN sender_digest text,
 ADD COLUMN provider_occurred_at timestamptz;
CREATE INDEX channel_inbox_provider_window ON km.channel_inbox
 (tenant_id,installation_id,generation,sender_digest,provider_occurred_at)
 WHERE provider_occurred_at IS NOT NULL;
