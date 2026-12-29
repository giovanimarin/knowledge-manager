-- Plans and invoices, only as a test. Nothing here charges anyone.
-- A test company is marked when it is created, and only it receives invoices.
ALTER TABLE km.organizations ADD COLUMN is_test boolean NOT NULL DEFAULT false;
CREATE FUNCTION km.keep_test_mark() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NEW.is_test<>OLD.is_test THEN
   RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='The test mark never changes';
 END IF;
 RETURN NEW;
END $$;
CREATE TRIGGER keep_test_mark BEFORE UPDATE OF is_test ON km.organizations
 FOR EACH ROW EXECUTE FUNCTION km.keep_test_mark();

CREATE TABLE km.billing_plans (
 id uuid PRIMARY KEY,
 name text NOT NULL UNIQUE CHECK(length(name) BETWEEN 1 AND 80),
 member_limit integer NOT NULL CHECK(member_limit BETWEEN 1 AND 10000),
 storage_bytes bigint NOT NULL CHECK(storage_bytes BETWEEN 1048576 AND 107374182400)
);
-- One line for each date from which the price changes.
CREATE TABLE km.billing_prices (
 plan_id uuid NOT NULL REFERENCES km.billing_plans,
 starts_on date NOT NULL,
 cents integer NOT NULL CHECK(cents BETWEEN 1 AND 100000000),
 PRIMARY KEY(plan_id,starts_on)
);
CREATE TABLE km.billing_subscriptions (
 tenant_id uuid PRIMARY KEY REFERENCES km.organizations(tenant_id),
 plan_id uuid NOT NULL REFERENCES km.billing_plans,
 since date NOT NULL
);
CREATE TABLE km.billing_invoices (
 tenant_id uuid NOT NULL REFERENCES km.organizations(tenant_id),
 id uuid NOT NULL,
 number integer NOT NULL,
 period_start date NOT NULL, period_end date NOT NULL,
 items jsonb NOT NULL,
 total_cents integer NOT NULL CHECK(total_cents>0),
 due_on date NOT NULL,
 issued_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 paid_at timestamptz,
 PRIMARY KEY(tenant_id,id),
 UNIQUE(tenant_id,number), UNIQUE(tenant_id,period_start),
 CHECK(period_end>=period_start)
);
CREATE TABLE km.billing_payments (
 tenant_id uuid NOT NULL,
 id uuid NOT NULL,
 invoice_id uuid NOT NULL,
 cents integer NOT NULL CHECK(cents>0),
 provider text NOT NULL CHECK(provider='simulated'),
 state text NOT NULL CHECK(state IN ('pending','approved','declined')),
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 decided_at timestamptz,
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,invoice_id) REFERENCES km.billing_invoices
);
-- An invoice is paid once, and one attempt waits at a time.
CREATE UNIQUE INDEX ON km.billing_payments(tenant_id,invoice_id) WHERE state<>'declined';

DO $$ DECLARE relation text; BEGIN
 FOREACH relation IN ARRAY ARRAY['billing_plans','billing_prices','billing_subscriptions','billing_invoices','billing_payments'] LOOP
   EXECUTE format('ALTER TABLE km.%I ENABLE ROW LEVEL SECURITY',relation);
   EXECUTE format('ALTER TABLE km.%I FORCE ROW LEVEL SECURITY',relation);
   EXECUTE format('CREATE POLICY control_migration_owner ON km.%I TO km_migrate USING (true) WITH CHECK (true)',relation);
 END LOOP;
 FOREACH relation IN ARRAY ARRAY['billing_subscriptions','billing_invoices','billing_payments'] LOOP
   EXECUTE format('CREATE POLICY tenant_scope ON km.%I USING (tenant_id=nullif(current_setting(''km.tenant_id'',true),'''')::uuid)',relation);
   EXECUTE format('GRANT SELECT ON km.%I TO km_app',relation);
 END LOOP;
END $$;

CREATE FUNCTION km.billing_guard() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM km.organizations WHERE tenant_id=NEW.tenant_id AND is_test) THEN
   RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='Only a test company receives invoices';
 END IF;
 -- What was issued does not change, except for being paid.
 IF TG_OP='UPDATE' AND to_jsonb(NEW)-'paid_at'<>to_jsonb(OLD)-'paid_at' THEN
   RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='An issued invoice does not change';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION km.billing_guard() FROM PUBLIC;
CREATE TRIGGER billing_guard BEFORE INSERT OR UPDATE ON km.billing_invoices
 FOR EACH ROW EXECUTE FUNCTION km.billing_guard();

-- The day in which the bills of a company are.
CREATE FUNCTION km.billing_today(target uuid) RETURNS date LANGUAGE sql STABLE
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT (clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date WHERE target IS NOT NULL;
$$;
CREATE FUNCTION km.billing_price(chosen uuid, day date) RETURNS integer LANGUAGE sql STABLE
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT cents FROM km.billing_prices WHERE plan_id=chosen AND starts_on<=day ORDER BY starts_on DESC LIMIT 1;
$$;

CREATE FUNCTION km.billing_usage(target uuid, OUT members bigint, OUT storage bigint) LANGUAGE sql STABLE
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT (SELECT count(*) FROM km.memberships WHERE tenant_id=target AND state='active'),
   (SELECT coalesce(sum(coalesce(object_size,octet_length(bytes))),0)::bigint FROM km.wiki_attachments WHERE tenant_id=target);
$$;

-- The plan and the use of the company of this session, and of no other.
CREATE FUNCTION km.company_plan() RETURNS jsonb LANGUAGE sql STABLE
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('test',o.is_test,'today',km.billing_today(o.tenant_id),
   'plan',p.name,'cents',km.billing_price(p.id,km.billing_today(o.tenant_id)),'since',s.since,
   'members',u.members,'storage',u.storage,
   'member_limit',e.member_limit,'storage_limit',e.storage_bytes)
 FROM km.organizations o CROSS JOIN LATERAL km.billing_usage(o.tenant_id) u
 LEFT JOIN km.tenant_entitlements e USING(tenant_id)
 LEFT JOIN km.billing_subscriptions s USING(tenant_id) LEFT JOIN km.billing_plans p ON p.id=s.plan_id
 WHERE o.tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid;
$$;

CREATE FUNCTION km.control_billing() RETURNS jsonb LANGUAGE sql STABLE
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object(
  'plans',coalesce((SELECT jsonb_agg(jsonb_build_object('id',p.id,'name',p.name,
     'member_limit',p.member_limit,'storage_bytes',p.storage_bytes,
     'prices',(SELECT jsonb_agg(jsonb_build_object('starts_on',r.starts_on,'cents',r.cents) ORDER BY r.starts_on DESC)
       FROM km.billing_prices r WHERE r.plan_id=p.id)) ORDER BY p.name) FROM km.billing_plans p),'[]'),
  'companies',coalesce((SELECT jsonb_agg(jsonb_build_object('id',o.tenant_id,'name',o.name,'test',o.is_test,
     'plan_id',s.plan_id,'today',km.billing_today(o.tenant_id),
     'invoices',CASE WHEN o.is_test THEN coalesce((SELECT jsonb_agg(to_jsonb(i)-'tenant_id'
         ||jsonb_build_object('payment',(SELECT q.state FROM km.billing_payments q
           WHERE (q.tenant_id,q.invoice_id)=(i.tenant_id,i.id) ORDER BY q.created_at DESC LIMIT 1))
         ORDER BY i.number DESC)
       FROM km.billing_invoices i WHERE i.tenant_id=o.tenant_id),'[]') END) ORDER BY o.name,o.tenant_id)
   FROM km.organizations o LEFT JOIN km.billing_subscriptions s USING(tenant_id) WHERE o.state<>'closed'),'[]'));
$$;

-- The limits apply to who enters the plan from now on. A price starts today or
-- later, so nothing already issued is touched.
CREATE FUNCTION km.control_plan(plan uuid, label text, members integer, bytes bigint, price integer, starts date)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE today date := (clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date; fresh boolean;
BEGIN
 PERFORM pg_advisory_xact_lock(71189058);
 IF EXISTS(SELECT FROM km.billing_plans WHERE name=label AND id<>plan) THEN RETURN false; END IF;
 fresh:=NOT EXISTS(SELECT FROM km.billing_plans WHERE id=plan);
 INSERT INTO km.billing_plans VALUES(plan,label,members,bytes)
 ON CONFLICT(id) DO UPDATE SET name=excluded.name,member_limit=excluded.member_limit,storage_bytes=excluded.storage_bytes;
 IF fresh THEN starts:=today;
 ELSIF km.billing_price(plan,starts)=price THEN RETURN true;
 ELSIF starts<today THEN RETURN false;
 END IF;
 INSERT INTO km.billing_prices VALUES(plan,starts,price)
 ON CONFLICT(plan_id,starts_on) DO UPDATE SET cents=excluded.cents;
 RETURN true;
END $$;

-- Without the confirmation it only says what would be above the new limit.
CREATE FUNCTION km.control_subscribe(target uuid, plan uuid, confirmed boolean)
RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE chosen km.billing_plans%ROWTYPE; used record; over boolean;
BEGIN
 PERFORM pg_advisory_xact_lock(71189004,hashtext(target::text));
 PERFORM pg_advisory_xact_lock(71189039,hashtext(target::text));
 SELECT * INTO chosen FROM km.billing_plans WHERE id=plan;
 IF NOT FOUND OR NOT EXISTS(SELECT FROM km.organizations WHERE tenant_id=target AND state<>'closed') THEN RETURN NULL; END IF;
 SELECT * INTO used FROM km.billing_usage(target);
 over:=used.members>chosen.member_limit OR used.storage>chosen.storage_bytes;
 IF over AND NOT confirmed THEN
   RETURN jsonb_build_object('changed',false,'members',used.members,'member_limit',chosen.member_limit,
     'storage',used.storage,'storage_limit',chosen.storage_bytes);
 END IF;
 INSERT INTO km.tenant_entitlements AS existing
 VALUES(target,'standard',NULL,chosen.member_limit,chosen.storage_bytes,0,'legacy')
 ON CONFLICT(tenant_id) DO UPDATE SET plan='standard',expires_at=NULL,
   member_limit=excluded.member_limit,storage_bytes=excluded.storage_bytes;
 INSERT INTO km.billing_subscriptions VALUES(target,plan,km.billing_today(target))
 ON CONFLICT(tenant_id) DO UPDATE SET plan_id=excluded.plan_id;
 INSERT INTO km.identity_audit(tenant_id,action,outcome,resource_id) VALUES(target,'billing.plan-changed','success',plan);
 RETURN jsonb_build_object('changed',true,'over',over);
END $$;

-- One invoice for each month since the company entered a plan, never ahead.
CREATE FUNCTION km.control_invoice(target uuid, request uuid, due date)
RETURNS uuid LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE contract km.billing_subscriptions%ROWTYPE; amount integer; label text;
 today date := km.billing_today(target); issued integer; first date; last date;
BEGIN
 PERFORM pg_advisory_xact_lock(71189058,hashtext(target::text));
 IF EXISTS(SELECT FROM km.billing_invoices WHERE tenant_id=target AND id=request) THEN RETURN request; END IF;
 IF due<today OR due>today+365 OR NOT EXISTS(SELECT FROM km.organizations WHERE tenant_id=target AND is_test AND state<>'closed')
   THEN RETURN NULL; END IF;
 SELECT * INTO contract FROM km.billing_subscriptions WHERE tenant_id=target;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT count(*) INTO issued FROM km.billing_invoices WHERE tenant_id=target;
 first:=(contract.since+make_interval(months=>issued))::date;
 last:=(contract.since+make_interval(months=>issued+1))::date-1;
 IF first>today THEN RETURN NULL; END IF;
 SELECT name INTO label FROM km.billing_plans WHERE id=contract.plan_id;
 amount:=km.billing_price(contract.plan_id,first);
 -- The company may have entered a plan created after its first month.
 IF amount IS NULL THEN amount:=km.billing_price(contract.plan_id,today); END IF;
 INSERT INTO km.billing_invoices(tenant_id,id,number,period_start,period_end,items,total_cents,due_on)
 VALUES(target,request,issued+1,first,last,
   jsonb_build_array(jsonb_build_object('description','Plano '||label,'quantity',1,'cents',amount)),amount,due);
 INSERT INTO km.identity_audit(tenant_id,action,outcome,resource_id) VALUES(target,'billing.invoice-issued','success',request);
 RETURN request;
END $$;

-- Registers the answer of the provider. A waiting attempt receives the answer
-- that was missing, and an invoice already paid accepts nothing else.
CREATE FUNCTION km.control_payment(target uuid, invoice uuid, request uuid, provider_name text, answer text)
RETURNS text LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE bill km.billing_invoices%ROWTYPE; waiting uuid; known text;
BEGIN
 PERFORM pg_advisory_xact_lock(71189058,hashtext(target::text));
 SELECT state INTO known FROM km.billing_payments WHERE tenant_id=target AND id=request;
 IF FOUND THEN RETURN known; END IF;
 SELECT * INTO bill FROM km.billing_invoices WHERE tenant_id=target AND id=invoice FOR UPDATE;
 IF NOT FOUND OR bill.paid_at IS NOT NULL OR answer NOT IN ('approved','declined','pending') THEN RETURN NULL; END IF;
 SELECT id INTO waiting FROM km.billing_payments WHERE tenant_id=target AND invoice_id=invoice AND state='pending';
 IF waiting IS NOT NULL THEN
   IF answer='pending' THEN RETURN 'pending'; END IF;
   UPDATE km.billing_payments SET state=answer,decided_at=clock_timestamp() WHERE tenant_id=target AND id=waiting;
 ELSE
   INSERT INTO km.billing_payments(tenant_id,id,invoice_id,cents,provider,state,decided_at)
   VALUES(target,request,invoice,bill.total_cents,provider_name,answer,CASE WHEN answer<>'pending' THEN clock_timestamp() END);
 END IF;
 IF answer='approved' THEN
   UPDATE km.billing_invoices SET paid_at=clock_timestamp() WHERE tenant_id=target AND id=invoice;
 END IF;
 INSERT INTO km.identity_audit(tenant_id,action,outcome,resource_id) VALUES(target,'billing.payment-'||answer,'success',invoice);
 RETURN answer;
END $$;

-- A company may be born as a test, and in a plan.
CREATE FUNCTION km.control_provision_as(
 principal_key text, request_key uuid, fingerprint text, organization uuid,
 display_name text, owner_email text, owner_name text, plan_kind text, revision text,
 invite_digest text, encrypted_invite text, test boolean, chosen uuid
) RETURNS jsonb LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE made jsonb;
BEGIN
 IF chosen IS NOT NULL AND NOT EXISTS(SELECT FROM km.billing_plans WHERE id=chosen) THEN RETURN NULL; END IF;
 PERFORM set_config('km.test_company',CASE WHEN test THEN 'on' ELSE '' END,true);
 made:=km.control_provision(principal_key,request_key,fingerprint,organization,display_name,
   owner_email,owner_name,plan_kind,revision,invite_digest,encrypted_invite);
 PERFORM set_config('km.test_company','',true);
 IF (made->>'tenant')::uuid=organization AND chosen IS NOT NULL THEN
   PERFORM km.control_subscribe(organization,chosen,true);
 END IF;
 RETURN made;
END $$;
CREATE FUNCTION km.mark_test_company() RETURNS trigger LANGUAGE plpgsql
SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 NEW.is_test:=NEW.is_test OR current_setting('km.test_company',true) IS NOT DISTINCT FROM 'on';
 RETURN NEW;
END $$;
CREATE TRIGGER mark_test_company BEFORE INSERT ON km.organizations
 FOR EACH ROW EXECUTE FUNCTION km.mark_test_company();

DROP FUNCTION km.control_tenants(uuid);
CREATE FUNCTION km.control_tenants(cursor_id uuid)
RETURNS TABLE(tenant_id uuid,name text,state text,member_count bigint,plan text,onboarding_guide boolean,is_test boolean)
LANGUAGE sql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT o.tenant_id,o.name,o.state,(SELECT count(*) FROM km.memberships m WHERE m.tenant_id=o.tenant_id AND m.state='active'),
   coalesce(p.name,e.plan,'standard'),coalesce(f.onboarding_guide,true),o.is_test
 FROM km.organizations o LEFT JOIN km.tenant_entitlements e USING(tenant_id) LEFT JOIN km.organization_features f USING(tenant_id)
 LEFT JOIN km.billing_subscriptions s USING(tenant_id) LEFT JOIN km.billing_plans p ON p.id=s.plan_id
 WHERE cursor_id IS NULL OR o.tenant_id>cursor_id ORDER BY o.tenant_id LIMIT 51;
$$;
REVOKE ALL ON FUNCTION km.control_tenants(uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_tenants(uuid) TO km_app;

REVOKE ALL ON FUNCTION km.billing_today(uuid),km.billing_price(uuid,date),km.billing_usage(uuid),km.company_plan(),
 km.control_billing(),km.control_plan(uuid,text,integer,bigint,integer,date),km.control_subscribe(uuid,uuid,boolean),
 km.control_invoice(uuid,uuid,date),km.control_payment(uuid,uuid,uuid,text,text),
 km.control_provision_as(text,uuid,text,uuid,text,text,text,text,text,text,text,boolean,uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.company_plan(),
 km.control_billing(),km.control_plan(uuid,text,integer,bigint,integer,date),km.control_subscribe(uuid,uuid,boolean),
 km.control_invoice(uuid,uuid,date),km.control_payment(uuid,uuid,uuid,text,text),
 km.control_provision_as(text,uuid,text,uuid,text,text,text,text,text,text,text,boolean,uuid) TO km_app;
