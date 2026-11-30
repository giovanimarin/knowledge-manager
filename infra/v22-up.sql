CREATE FUNCTION km.protect_sso_emergency() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,km AS $$
BEGIN
 IF NOT (OLD.sso_emergency AND OLD.state='active' AND OLD.admin AND OLD.totp_secret IS NOT NULL) THEN
   IF TG_OP='DELETE' THEN RETURN OLD; END IF;
   RETURN NEW;
 END IF;
 IF TG_OP='UPDATE' AND NEW.sso_emergency AND NEW.state='active' AND NEW.admin AND NEW.totp_secret IS NOT NULL THEN
   RETURN NEW;
 END IF;
 IF EXISTS(SELECT 1 FROM km.organizations WHERE tenant_id=OLD.tenant_id AND require_sso)
  AND NOT EXISTS(SELECT 1 FROM km.memberships WHERE tenant_id=OLD.tenant_id AND id<>OLD.id
    AND sso_emergency AND state='active' AND admin AND totp_secret IS NOT NULL) THEN
   RAISE EXCEPTION 'Required SSO needs a protected emergency administrator' USING ERRCODE='23514';
 END IF;
 IF TG_OP='DELETE' THEN RETURN OLD; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER identity_keep_emergency
 BEFORE UPDATE OF sso_emergency,state,admin,totp_secret OR DELETE ON km.memberships
 FOR EACH ROW EXECUTE FUNCTION km.protect_sso_emergency();
