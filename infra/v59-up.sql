-- What happens to a test company that does not pay, step by step. No other
-- company can be restricted for it, and no step erases anything.
ALTER TABLE km.organizations ADD COLUMN billing_stage text NOT NULL DEFAULT 'none'
 CHECK(billing_stage IN ('none','notice','second_notice','ai_paused','read_only','suspended')),
 ADD CONSTRAINT billing_only_in_test CHECK(billing_stage='none' OR is_test);

-- Why a company is suspended. It returns only when no reason is left.
CREATE TABLE km.company_holds (
 tenant_id uuid NOT NULL REFERENCES km.organizations ON DELETE CASCADE,
 reason text NOT NULL CHECK(reason IN ('operator','late_payment')),
 since timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,reason)
);
INSERT INTO km.company_holds(tenant_id,reason) SELECT tenant_id,'operator' FROM km.organizations WHERE state='suspended';

-- The simulated clock belongs to one company and only goes forward.
CREATE TABLE km.billing_clocks (
 tenant_id uuid PRIMARY KEY REFERENCES km.organizations ON DELETE CASCADE,
 days integer NOT NULL CHECK(days BETWEEN 0 AND 3650)
);
-- Days after the due date in which each step begins.
CREATE TABLE km.billing_rules (
 singleton boolean PRIMARY KEY DEFAULT true CHECK(singleton),
 notice integer NOT NULL DEFAULT 1, second_notice integer NOT NULL DEFAULT 5, ai_paused integer NOT NULL DEFAULT 10,
 read_only integer NOT NULL DEFAULT 15, suspended integer NOT NULL DEFAULT 30,
 CHECK(notice>=1 AND notice<second_notice AND second_notice<ai_paused AND ai_paused<read_only AND read_only<suspended AND suspended<=365)
);
INSERT INTO km.billing_rules DEFAULT VALUES;

DO $$ DECLARE relation text; BEGIN
 FOREACH relation IN ARRAY ARRAY['company_holds','billing_clocks','billing_rules'] LOOP
   EXECUTE format('ALTER TABLE km.%I ENABLE ROW LEVEL SECURITY',relation);
   EXECUTE format('ALTER TABLE km.%I FORCE ROW LEVEL SECURITY',relation);
   EXECUTE format('CREATE POLICY control_migration_owner ON km.%I TO km_migrate USING (true) WITH CHECK (true)',relation);
 END LOOP;
END $$;

CREATE FUNCTION km.keep_billing_clock() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 IF NOT EXISTS(SELECT FROM km.organizations WHERE tenant_id=NEW.tenant_id AND is_test)
   OR (TG_OP='UPDATE' AND NEW.days<OLD.days) THEN
   RAISE EXCEPTION USING ERRCODE='23514', MESSAGE='The clock belongs to a test company and only goes forward';
 END IF;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION km.keep_billing_clock() FROM PUBLIC;
CREATE TRIGGER keep_billing_clock BEFORE INSERT OR UPDATE ON km.billing_clocks
 FOR EACH ROW EXECUTE FUNCTION km.keep_billing_clock();

CREATE OR REPLACE FUNCTION km.billing_today(target uuid) RETURNS date LANGUAGE sql STABLE
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT (clock_timestamp() AT TIME ZONE 'America/Sao_Paulo')::date
   +coalesce((SELECT days FROM km.billing_clocks WHERE tenant_id=target),0);
$$;

CREATE FUNCTION km.billing_steps() RETURNS TABLE(stage text,starts integer,ordinal integer) LANGUAGE sql STABLE
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT v.stage,v.starts,v.ordinal FROM km.billing_rules r CROSS JOIN LATERAL (VALUES
  ('none',0,0),('notice',r.notice,1),('second_notice',r.second_notice,2),('ai_paused',r.ai_paused,3),
  ('read_only',r.read_only,4),('suspended',r.suspended,5)) v(stage,starts,ordinal);
$$;

-- Puts the company in the step of its oldest open invoice, and records each one
-- it goes through. A payment brings it back, except from a manual suspension.
CREATE FUNCTION km.billing_refresh(target uuid) RETURNS text LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE company km.organizations%ROWTYPE; late integer; cause uuid; former integer; wanted record; step record;
BEGIN
 SELECT * INTO company FROM km.organizations WHERE tenant_id=target AND is_test AND state<>'closed' FOR NO KEY UPDATE;
 IF NOT FOUND THEN RETURN NULL; END IF;
 SELECT km.billing_today(target)-due_on,id INTO late,cause FROM km.billing_invoices
  WHERE tenant_id=target AND paid_at IS NULL ORDER BY due_on,number LIMIT 1;
 SELECT * INTO wanted FROM km.billing_steps() s WHERE s.starts<=greatest(coalesce(late,0),0) ORDER BY s.ordinal DESC LIMIT 1;
 IF wanted.stage=company.billing_stage THEN RETURN wanted.stage; END IF;
 SELECT s.ordinal INTO former FROM km.billing_steps() s WHERE s.stage=company.billing_stage;
 FOR step IN SELECT s.stage FROM km.billing_steps() s WHERE s.ordinal>former AND s.ordinal<=wanted.ordinal ORDER BY s.ordinal LOOP
   INSERT INTO km.identity_audit(tenant_id,action,outcome,resource_id) VALUES(target,'billing.late-'||step.stage,'success',cause);
 END LOOP;
 IF wanted.ordinal<former THEN
   INSERT INTO km.identity_audit(tenant_id,action,outcome,resource_id) VALUES(target,'billing.restriction-'||wanted.stage,'success',target);
 END IF;
 IF wanted.stage='suspended' THEN
   -- It was already suspended for something else, which goes on by itself.
   IF company.state='suspended' THEN
     INSERT INTO km.company_holds(tenant_id,reason) VALUES(target,'operator') ON CONFLICT DO NOTHING;
   END IF;
   INSERT INTO km.company_holds(tenant_id,reason) VALUES(target,'late_payment') ON CONFLICT DO NOTHING;
   UPDATE km.session_families SET revoked_at=clock_timestamp() WHERE tenant_id=target AND revoked_at IS NULL;
   UPDATE km.channel_links SET revoked_at=clock_timestamp() WHERE tenant_id=target AND revoked_at IS NULL;
 ELSE
   DELETE FROM km.company_holds WHERE tenant_id=target AND reason='late_payment';
 END IF;
 UPDATE km.organizations SET billing_stage=wanted.stage,policy_epoch=policy_epoch+1,
   state=CASE WHEN EXISTS(SELECT FROM km.company_holds h WHERE h.tenant_id=target) THEN 'suspended'
     WHEN company.billing_stage='suspended' THEN 'active' ELSE state END
  WHERE tenant_id=target;
 RETURN wanted.stage;
END $$;

-- Real days also pass. Called by the maintenance service.
CREATE FUNCTION km.billing_due() RETURNS void LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE one record;
BEGIN
 FOR one IN SELECT o.tenant_id FROM km.organizations o WHERE o.is_test AND o.state<>'closed'
   AND EXISTS(SELECT FROM km.billing_invoices i WHERE i.tenant_id=o.tenant_id AND i.paid_at IS NULL
     AND i.due_on<km.billing_today(o.tenant_id)
     HAVING o.billing_stage<>(SELECT s.stage FROM km.billing_steps() s
       WHERE s.starts<=km.billing_today(o.tenant_id)-min(i.due_on) ORDER BY s.ordinal DESC LIMIT 1)) ORDER BY o.tenant_id LOOP
   PERFORM pg_advisory_xact_lock(71189058,hashtext(one.tenant_id::text));
   PERFORM km.billing_refresh(one.tenant_id);
 END LOOP;
END $$;

-- Without a number of days, goes to the first day after the due date.
CREATE FUNCTION km.control_billing_clock(target uuid, ahead integer) RETURNS text LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE due date;
BEGIN
 PERFORM pg_advisory_xact_lock(71189058,hashtext(target::text));
 IF NOT EXISTS(SELECT FROM km.organizations WHERE tenant_id=target AND is_test AND state<>'closed') THEN RETURN NULL; END IF;
 IF ahead IS NULL THEN
   SELECT min(due_on) INTO due FROM km.billing_invoices WHERE tenant_id=target AND paid_at IS NULL;
   IF due IS NULL THEN RETURN NULL; END IF;
   ahead:=greatest(due+(SELECT notice FROM km.billing_rules)-km.billing_today(target),0);
 END IF;
 IF ahead NOT BETWEEN 0 AND 366 THEN RETURN NULL; END IF;
 INSERT INTO km.billing_clocks AS c VALUES(target,ahead)
  ON CONFLICT(tenant_id) DO UPDATE SET days=c.days+excluded.days;
 INSERT INTO km.identity_audit(tenant_id,action,outcome,resource_id) VALUES(target,'billing.clock-advanced','success',target);
 RETURN km.billing_refresh(target);
END $$;

CREATE FUNCTION km.control_billing_rules(first integer, second integer, ai integer, reading integer, stop integer)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 UPDATE km.billing_rules SET notice=first,second_notice=second,ai_paused=ai,read_only=reading,suspended=stop;
 INSERT INTO km.identity_audit(tenant_id,action,outcome,resource_id)
  SELECT tenant_id,'billing.rules-changed','success',tenant_id FROM km.organizations WHERE is_test AND state<>'closed';
 PERFORM km.billing_refresh(tenant_id) FROM (SELECT tenant_id FROM km.organizations
   WHERE is_test AND state<>'closed' ORDER BY tenant_id) o;
 RETURN true;
END $$;

-- A payment or an invoice may change the step at once.
CREATE FUNCTION km.billing_changed() RETURNS trigger LANGUAGE plpgsql
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 PERFORM km.billing_refresh(NEW.tenant_id);
 RETURN NULL;
END $$;
REVOKE ALL ON FUNCTION km.billing_changed() FROM PUBLIC;
CREATE TRIGGER billing_changed AFTER UPDATE OF paid_at ON km.billing_invoices
 FOR EACH ROW EXECUTE FUNCTION km.billing_changed();

-- The manual suspension is one reason, apart from the other.
CREATE OR REPLACE FUNCTION km.control_lifecycle(target uuid, desired text, operator_id uuid)
RETURNS boolean LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
DECLARE former text; late boolean; held boolean;
BEGIN
 IF desired NOT IN ('active','suspended') THEN RETURN false; END IF;
 SELECT state INTO former FROM km.organizations WHERE tenant_id=target AND state IN ('active','suspended') FOR NO KEY UPDATE;
 IF NOT FOUND THEN RETURN false; END IF;
 SELECT coalesce(bool_or(reason='late_payment'),false),coalesce(bool_or(reason='operator'),false) INTO late,held
   FROM km.company_holds WHERE tenant_id=target;
 IF desired='suspended' THEN
   IF held OR (former='suspended' AND NOT late) THEN RETURN false; END IF;
   INSERT INTO km.company_holds(tenant_id,reason) VALUES(target,'operator');
   UPDATE km.session_families SET revoked_at=clock_timestamp() WHERE tenant_id=target AND revoked_at IS NULL;
   UPDATE km.channel_links SET revoked_at=clock_timestamp() WHERE tenant_id=target AND revoked_at IS NULL;
 ELSE
   IF former='active' OR (late AND NOT held) THEN RETURN false; END IF;
   DELETE FROM km.company_holds WHERE tenant_id=target AND reason='operator';
 END IF;
 UPDATE km.organizations SET policy_epoch=policy_epoch+1,
   state=CASE WHEN desired='suspended' OR late THEN 'suspended' ELSE 'active' END WHERE tenant_id=target;
 INSERT INTO km.identity_audit(tenant_id,action,outcome,resource_id)
   VALUES(target,'platform.tenant.'||desired,'success',target);
 RETURN true;
END $$;

-- What a company knows about itself. The amounts stay with who may read bills.
CREATE FUNCTION km.company_standing() RETURNS jsonb LANGUAGE sql STABLE
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('stage',o.billing_stage,
  'next',(SELECT n.stage FROM km.billing_steps() n WHERE n.ordinal=s.ordinal+1),
  'next_on',(SELECT i.due_on+n.starts FROM km.billing_steps() n,km.billing_invoices i
    WHERE n.ordinal=s.ordinal+1 AND i.tenant_id=o.tenant_id AND i.paid_at IS NULL ORDER BY i.due_on LIMIT 1))
 FROM km.organizations o JOIN km.billing_steps() s ON s.stage=o.billing_stage
 WHERE o.tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid;
$$;
CREATE FUNCTION km.control_billing_standing() RETURNS jsonb LANGUAGE sql STABLE
SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
 SELECT jsonb_build_object('rules',(SELECT to_jsonb(r)-'singleton' FROM km.billing_rules r),
  'stages',(SELECT coalesce(jsonb_object_agg(o.tenant_id,jsonb_build_object('stage',o.billing_stage,
     'suspended',o.state='suspended','manual',o.state='suspended' AND
       (o.billing_stage<>'suspended' OR EXISTS(SELECT FROM km.company_holds h WHERE h.tenant_id=o.tenant_id AND h.reason='operator')))),'{}')
   FROM km.organizations o WHERE o.is_test AND o.state<>'closed'));
$$;

REVOKE ALL ON FUNCTION km.billing_steps(),km.billing_refresh(uuid),km.billing_due(),km.control_billing_clock(uuid,integer),
 km.control_billing_rules(integer,integer,integer,integer,integer),km.company_standing(),km.control_billing_standing() FROM PUBLIC;
GRANT EXECUTE ON FUNCTION km.control_billing_clock(uuid,integer),
 km.control_billing_rules(integer,integer,integer,integer,integer),km.company_standing(),km.control_billing_standing() TO km_app;
GRANT EXECUTE ON FUNCTION km.billing_due() TO km_maintenance;
