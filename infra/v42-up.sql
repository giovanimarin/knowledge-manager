CREATE TABLE km.public_trial_requests (
 tenant_id uuid PRIMARY KEY,
 proof_digest text NOT NULL,
 recipient_digest text NOT NULL,
 address_digest text NOT NULL,
 draft text NOT NULL,
 issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '30 minutes',
 confirmed_at timestamptz
);
CREATE INDEX ON km.public_trial_requests (recipient_digest,issued_at);
CREATE INDEX ON km.public_trial_requests (address_digest,issued_at);
ALTER TABLE km.public_trial_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.public_trial_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.public_trial_requests
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
CREATE POLICY trial_migration_owner ON km.public_trial_requests TO km_migrate
 USING (true) WITH CHECK (true);
GRANT SELECT,UPDATE(confirmed_at,draft,expires_at) ON km.public_trial_requests TO km_app;

CREATE FUNCTION km.issue_public_trial(
 target uuid, proof text, recipient text, address_key text, encrypted_draft text
) RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM pg_advisory_xact_lock(71189042);
 DELETE FROM km.public_trial_requests
   WHERE (confirmed_at IS NULL AND issued_at<now()-interval '1 day')
      OR (confirmed_at IS NOT NULL AND confirmed_at<now()-interval '90 days');
 IF EXISTS (SELECT FROM km.public_trial_requests
      WHERE recipient_digest=recipient
        AND (confirmed_at IS NOT NULL OR expires_at>now()))
   OR (SELECT count(*) FROM km.public_trial_requests
      WHERE address_digest=address_key AND issued_at>now()-interval '1 hour')>=30
   OR (SELECT count(*) FROM km.public_trial_requests
      WHERE issued_at>now()-interval '1 hour')>=200 THEN
   RETURN false;
 END IF;
 INSERT INTO km.public_trial_requests
   (tenant_id,proof_digest,recipient_digest,address_digest,draft)
 VALUES(target,proof,recipient,address_key,encrypted_draft);
 RETURN true;
END $$;
REVOKE ALL ON FUNCTION km.issue_public_trial(uuid,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.issue_public_trial(uuid,text,text,text,text) TO km_app;
