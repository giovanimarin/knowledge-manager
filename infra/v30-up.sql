CREATE TABLE km.channel_media_usage (
 tenant_id uuid NOT NULL, attachment_id uuid NOT NULL,
 operation text NOT NULL CHECK(operation IN ('document','ocr','vision','transcription')),
 input_bytes integer NOT NULL CHECK(input_bytes>0),
 output_bytes integer NOT NULL CHECK(output_bytes>=0),
 duration_ms integer NOT NULL CHECK(duration_ms>=0),
 occurred_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,attachment_id),
 FOREIGN KEY(tenant_id) REFERENCES km.organizations(tenant_id)
);
ALTER TABLE km.channel_media_usage ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.channel_media_usage FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.channel_media_usage
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
GRANT SELECT,INSERT ON km.channel_media_usage TO km_app;
