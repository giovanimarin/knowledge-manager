ALTER TABLE km.conversation_turns
 ADD COLUMN channel_link_id uuid,
 ADD FOREIGN KEY(tenant_id,channel_link_id) REFERENCES km.channel_links(tenant_id,id);
