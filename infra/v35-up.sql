CREATE OR REPLACE FUNCTION km.channel_due_tenants() RETURNS TABLE(tenant_id uuid)
LANGUAGE sql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT work.tenant_id FROM (
    SELECT i.tenant_id,min(i.due_at) due_at FROM km.channel_inbox i
      WHERE i.state='pending' AND i.due_at<=clock_timestamp() GROUP BY i.tenant_id
    UNION ALL
    SELECT o.tenant_id,min(o.due_at) FROM km.channel_outbox o
      WHERE (o.state='pending' AND o.due_at<=clock_timestamp())
         OR (o.state='sending' AND o.send_until<=clock_timestamp()) GROUP BY o.tenant_id
    UNION ALL
    SELECT n.tenant_id,min(n.available_at) FROM km.channel_notifications n
      JOIN km.channel_notification_targets t USING (tenant_id,member_id,category)
      JOIN km.notification_preferences p USING (tenant_id,member_id,category)
      JOIN km.channel_links l ON (l.tenant_id,l.id)=(t.tenant_id,t.link_id)
      JOIN km.channel_installations i ON (i.tenant_id,i.id)=(l.tenant_id,l.installation_id)
      WHERE (n.critical OR p.enabled) AND NOT n.queued_externally AND n.read_at IS NULL AND n.available_at<=clock_timestamp()
        AND l.member_id=n.member_id AND l.revoked_at IS NULL AND l.expires_at>clock_timestamp()
        AND l.provider_subject IS NOT NULL AND i.active
      GROUP BY n.tenant_id
    UNION ALL
    SELECT i.tenant_id,min(i.received_at) FROM km.channel_inbox i
      WHERE i.payload<>'' AND i.received_at<=clock_timestamp()-interval '24 hours' GROUP BY i.tenant_id
    UNION ALL
    SELECT o.tenant_id,min(o.expires_at) FROM km.channel_outbox o
      WHERE o.payload<>'' AND o.state<>'sending' AND o.expires_at<=clock_timestamp() GROUP BY o.tenant_id
    UNION ALL
    SELECT i.tenant_id,min(i.provider_occurred_at) FROM km.channel_inbox i
      WHERE i.provider_occurred_at<=clock_timestamp()-interval '24 hours' GROUP BY i.tenant_id
  ) work GROUP BY work.tenant_id ORDER BY min(work.due_at),work.tenant_id LIMIT 32;
$$;

