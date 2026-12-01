ALTER TABLE km.channel_outbox ADD COLUMN provider_ref text;
CREATE UNIQUE INDEX channel_outbox_provider_receipt ON km.channel_outbox
 (tenant_id,installation_id,generation,destination,provider_ref)
 WHERE provider_ref IS NOT NULL;
