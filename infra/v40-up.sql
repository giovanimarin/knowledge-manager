CREATE FUNCTION km.control_quota(target uuid, maximum integer, bytes_limit bigint)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF maximum NOT BETWEEN 1 AND 10000 OR bytes_limit NOT BETWEEN 1048576 AND 107374182400
   OR NOT EXISTS(SELECT FROM km.organizations WHERE tenant_id=target AND state<>'closed')
   THEN RETURN false; END IF;
 PERFORM pg_advisory_xact_lock(71189004,hashtext(target::text));
 PERFORM pg_advisory_xact_lock(71189039,hashtext(target::text));
 IF (SELECT count(*) FROM km.memberships WHERE tenant_id=target AND state='active')>maximum
   OR (SELECT coalesce(sum(coalesce(object_size,octet_length(bytes))),0) FROM km.wiki_attachments
     WHERE tenant_id=target)>bytes_limit THEN RETURN false; END IF;
 INSERT INTO km.tenant_entitlements AS existing
 VALUES(target,'standard',NULL,maximum,bytes_limit,0,'legacy')
 ON CONFLICT(tenant_id) DO UPDATE SET member_limit=excluded.member_limit,storage_bytes=excluded.storage_bytes
 WHERE existing.plan='standard';
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION km.control_quota(uuid,integer,bigint) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_quota(uuid,integer,bigint) TO km_app;

CREATE FUNCTION km.control_convert_trial(target uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(71189039,hashtext(target::text));
 UPDATE km.tenant_entitlements SET plan='standard',expires_at=NULL
   WHERE tenant_id=target AND plan='trial'
   AND EXISTS (SELECT FROM km.organizations WHERE tenant_id=target AND state<>'closed');
 RETURN FOUND;
END $$;
REVOKE ALL ON FUNCTION km.control_convert_trial(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_convert_trial(uuid) TO km_app;
