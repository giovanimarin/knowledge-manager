ALTER TABLE km.channel_notifications
 ADD COLUMN resource_id uuid,
 ADD COLUMN available_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 ADD COLUMN cadence text NOT NULL DEFAULT 'immediate'
   CHECK(cadence IN ('immediate','daily','weekly'));
CREATE INDEX channel_notifications_available ON km.channel_notifications(tenant_id,member_id,available_at);
