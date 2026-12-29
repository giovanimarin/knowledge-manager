\set ON_ERROR_STOP on
BEGIN;
-- The local restore has no authoritative post-snapshot lifecycle stream yet.
-- Preserve identity history for reconciliation and deny restored credentials.
INSERT INTO km.company_holds(tenant_id,reason) SELECT tenant_id,'operator' FROM km.organizations WHERE state IN ('active','suspended') ON CONFLICT DO NOTHING;
UPDATE km.organizations SET state='suspended', policy_epoch=policy_epoch+1 WHERE state='active';
UPDATE km.session_families SET revoked_at=now() WHERE revoked_at IS NULL;
UPDATE km.channel_links SET revoked_at=now() WHERE revoked_at IS NULL;
UPDATE km.service_clients SET revoked_at=now() WHERE revoked_at IS NULL;
DELETE FROM km.service_tokens;
DELETE FROM km.proofs;
COMMIT;
