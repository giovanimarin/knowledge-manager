CREATE FUNCTION km.seed_identity_roles(target uuid)
RETURNS void LANGUAGE sql SET search_path=pg_catalog,pg_temp AS $$
  INSERT INTO km.identity_roles(tenant_id,id,name,actions,require_mfa)
 SELECT target,gen_random_uuid(),name,actions,require_mfa FROM (VALUES
   ('Leitor',ARRAY['content.read','knowledge.query'],false),
   ('Comentarista',ARRAY['content.read','knowledge.query','content.comment'],false),
   ('Editor',ARRAY['content.read','knowledge.query','content.comment','content.edit','content.publish'],false),
   ('Aprovador',ARRAY['content.read','content.comment','content.approve'],true),
   ('Administrador de espaço',ARRAY['content.acl.manage'],true),
   ('Gestor de conhecimento',ARRAY['knowledge.govern'],true),
   ('Financeiro',ARRAY['billing.read'],true),
   ('Auditor',ARRAY['identity.audit.read'],true)
 ) AS preset(name,actions,require_mfa);
$$;
REVOKE ALL ON FUNCTION km.seed_identity_roles(uuid) FROM PUBLIC;

CREATE TABLE km.tenant_entitlements (
 tenant_id uuid PRIMARY KEY REFERENCES km.organizations(tenant_id),
 plan text NOT NULL CHECK(plan IN ('trial','standard')),
 expires_at timestamptz,
 member_limit integer NOT NULL CHECK(member_limit BETWEEN 1 AND 10000),
 storage_bytes bigint NOT NULL CHECK(storage_bytes>0),
 credit_cents integer NOT NULL CHECK(credit_cents>=0),
 terms_revision text NOT NULL
);
ALTER TABLE km.tenant_entitlements ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.tenant_entitlements FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.tenant_entitlements
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
CREATE POLICY control_migration_owner ON km.tenant_entitlements TO km_migrate
 USING (true) WITH CHECK (true);
GRANT SELECT ON km.tenant_entitlements TO km_app;

CREATE TABLE km.organization_features (
 tenant_id uuid PRIMARY KEY REFERENCES km.organizations(tenant_id),
 onboarding_guide boolean NOT NULL DEFAULT true
);
ALTER TABLE km.organization_features ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.organization_features FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.organization_features
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
CREATE POLICY control_migration_owner ON km.organization_features TO km_migrate
 USING (true) WITH CHECK (true);
GRANT SELECT ON km.organization_features TO km_app;

CREATE FUNCTION km.control_onboarding_guide(target uuid, enabled boolean)
RETURNS boolean LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 WITH changed AS (
   INSERT INTO km.organization_features(tenant_id,onboarding_guide)
   SELECT tenant_id,enabled FROM km.organizations WHERE tenant_id=target AND state<>'closed'
   ON CONFLICT(tenant_id) DO UPDATE SET onboarding_guide=excluded.onboarding_guide
   RETURNING tenant_id
 )
 SELECT EXISTS(SELECT FROM changed);
$$;
REVOKE ALL ON FUNCTION km.control_onboarding_guide(uuid,boolean) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_onboarding_guide(uuid,boolean) TO km_app;

CREATE FUNCTION km.control_tenants(cursor_id uuid)
RETURNS TABLE(tenant_id uuid,name text,state text,member_count bigint,plan text,onboarding_guide boolean)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
  SELECT o.tenant_id,o.name,o.state,(SELECT count(*) FROM km.memberships m WHERE m.tenant_id=o.tenant_id AND m.state='active'),coalesce(e.plan,'standard'),coalesce(f.onboarding_guide,true)
  FROM km.organizations o LEFT JOIN km.tenant_entitlements e USING(tenant_id) LEFT JOIN km.organization_features f USING(tenant_id) WHERE cursor_id IS NULL OR o.tenant_id>cursor_id ORDER BY o.tenant_id LIMIT 51;
$$;
REVOKE ALL ON FUNCTION km.control_tenants(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_tenants(uuid) TO km_app;

CREATE TABLE km.control_provision_requests (
 principal text NOT NULL, request_id uuid NOT NULL, body_hash text NOT NULL,
 tenant_id uuid NOT NULL REFERENCES km.organizations(tenant_id),
 invitation text NOT NULL,
 PRIMARY KEY(principal,request_id)
);

CREATE FUNCTION km.control_provision(
 principal_key text, request_key uuid, fingerprint text, organization uuid,
 display_name text, owner_email text, owner_name text, plan_kind text, revision text,
 invite_digest text, encrypted_invite text
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE existing km.control_provision_requests%ROWTYPE;
BEGIN
 PERFORM pg_advisory_xact_lock(71189002);
 SELECT * INTO existing FROM km.control_provision_requests
   WHERE principal=principal_key AND request_id=request_key;
 IF FOUND THEN
   IF existing.body_hash<>fingerprint THEN RETURN NULL; END IF;
   RETURN jsonb_build_object('tenant',existing.tenant_id,'invitation',existing.invitation);
 END IF;
 IF plan_kind NOT IN ('trial','standard') OR NOT EXISTS(
   SELECT 1 FROM km.deployment_identity WHERE singleton AND mode='shared'
 ) THEN RETURN NULL; END IF;
 INSERT INTO km.organizations(tenant_id,name) VALUES(organization,display_name);
 INSERT INTO km.tenant_entitlements VALUES(
   organization,plan_kind,
   CASE WHEN plan_kind='trial' THEN now()+interval '14 days' END,
   CASE WHEN plan_kind='trial' THEN 10 ELSE 100 END,
   CASE WHEN plan_kind='trial' THEN 1000000000 ELSE 52428800 END,
   CASE WHEN plan_kind='trial' THEN 2000 ELSE 0 END,revision
 );
 PERFORM km.seed_identity_roles(organization);
 INSERT INTO km.proofs(tenant_id,digest,kind,payload,expires_at)
 VALUES(organization,invite_digest,'invite',
   jsonb_build_object('email',owner_email,'name',owner_name,'guestUntil',NULL,'provisionAdmin',true),
   now()+interval '1 day');
 INSERT INTO km.control_provision_requests VALUES(principal_key,request_key,fingerprint,organization,encrypted_invite);
 INSERT INTO km.identity_audit(tenant_id,action,outcome,resource_id)
 VALUES(organization,'identity.organization-provisioned','success',organization);
 RETURN jsonb_build_object('tenant',organization,'invitation',encrypted_invite);
END $$;
REVOKE ALL ON FUNCTION km.control_provision(text,uuid,text,uuid,text,text,text,text,text,text,text) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_provision(text,uuid,text,uuid,text,text,text,text,text,text,text) TO km_app;

CREATE FUNCTION km.control_membership_quota() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
DECLARE maximum integer;
 trial_ends timestamptz;
BEGIN
 IF NEW.state<>'active' THEN RETURN NEW; END IF;
 IF TG_OP='UPDATE' THEN
   IF OLD.state='active' THEN RETURN NEW; END IF;
 END IF;
 PERFORM pg_advisory_xact_lock(71189039,hashtext(NEW.tenant_id::text));
 SELECT e.member_limit,e.expires_at INTO maximum,trial_ends
   FROM km.tenant_entitlements e WHERE e.tenant_id=NEW.tenant_id;
 IF maximum IS NULL THEN RETURN NEW; END IF;
 IF trial_ends<=now() THEN
   RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Trial expired', CONSTRAINT='control_member_limit';
 END IF;
 IF (SELECT count(*) FROM km.memberships WHERE tenant_id=NEW.tenant_id AND state='active')>=maximum
 THEN RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Member quota reached', CONSTRAINT='control_member_limit'; END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER control_membership_quota BEFORE INSERT OR UPDATE OF state ON km.memberships
 FOR EACH ROW EXECUTE FUNCTION km.control_membership_quota();
