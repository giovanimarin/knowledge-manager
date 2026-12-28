-- Knowledge read directly from its origin. A source document reuses the
-- access rules, versions and citations of a page, but is never a wiki page.
ALTER TABLE km.ingest_sources DROP CONSTRAINT ingest_sources_provider_check;
ALTER TABLE km.ingest_sources ADD CONSTRAINT ingest_sources_provider_check CHECK(provider IN
 ('github','gitlab','bitbucket','drive','sharepoint','onedrive','confluence','notion','s3','gcs','upload'));
ALTER TABLE km.ingest_sources DROP CONSTRAINT ingest_source_credential_complete;
ALTER TABLE km.ingest_sources
 ADD COLUMN direct boolean NOT NULL DEFAULT false,
 ADD COLUMN created_by uuid,
 ADD COLUMN branch text,
 ADD COLUMN folder text,
 ADD COLUMN access_state text NOT NULL DEFAULT 'ok' CHECK(access_state IN ('ok','denied')),
 ADD COLUMN sync_error text,
 ADD COLUMN sync_attempts integer NOT NULL DEFAULT 0,
 ADD COLUMN synced_at timestamptz,
 ADD COLUMN next_sync_at timestamptz,
 ADD COLUMN skipped integer NOT NULL DEFAULT 0,
 ADD FOREIGN KEY(tenant_id,created_by) REFERENCES km.memberships(tenant_id,id),
 ADD CONSTRAINT ingest_source_credential_complete CHECK(
  (direct AND runner_id IS NULL AND created_by IS NOT NULL AND provider IS NOT NULL) OR
  (NOT direct AND ((runner_id IS NULL AND credential IS NULL AND target IS NULL)
    OR (runner_id IS NOT NULL AND credential IS NOT NULL AND target IS NOT NULL))));
CREATE UNIQUE INDEX ingest_upload_source ON km.ingest_sources(tenant_id,space_id)
 WHERE direct AND provider='upload' AND revoked_at IS NULL;

ALTER TABLE km.ingest_objects DROP CONSTRAINT ingest_objects_state_check;
ALTER TABLE km.ingest_objects ADD CONSTRAINT ingest_objects_state_check
 CHECK(state IN ('draft','quarantine','deleted','direct'));
ALTER TABLE km.ingest_objects
 ADD COLUMN status text NOT NULL DEFAULT 'ready' CHECK(status IN ('processing','ready','error','blocked')),
 ADD COLUMN error text,
 ADD COLUMN title text,
 ADD COLUMN sent_by uuid,
 ADD COLUMN url text,
 ADD COLUMN pending_version text,
 ADD COLUMN pending_attachment uuid,
 ADD COLUMN unread_pages integer NOT NULL DEFAULT 0,
 ADD COLUMN attempts integer NOT NULL DEFAULT 0,
 ADD COLUMN next_at timestamptz NOT NULL DEFAULT now(),
 ADD COLUMN changed_at timestamptz NOT NULL DEFAULT now(),
 ADD FOREIGN KEY(tenant_id,sent_by) REFERENCES km.memberships(tenant_id,id);
CREATE INDEX ingest_objects_work ON km.ingest_objects(tenant_id,next_at) WHERE status='processing';

ALTER TABLE km.wiki_pages ADD COLUMN source_id uuid,
 ADD FOREIGN KEY(tenant_id,source_id) REFERENCES km.ingest_sources(tenant_id,id);
CREATE INDEX wiki_pages_source ON km.wiki_pages(tenant_id,source_id) WHERE source_id IS NOT NULL;
-- Earlier versions of a file stay stored, but only the newest one is indexed.
ALTER TABLE km.wiki_attachments ADD COLUMN origin_url text, ADD COLUMN superseded_at timestamptz;

CREATE OR REPLACE FUNCTION km.ingest_freeze_files() RETURNS trigger
 LANGUAGE plpgsql SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO km.ingest_publication_files(tenant_id,page_id,publication_id,attachment_id,digest)
  SELECT tenant_id,page_id,NEW.id,id,sha256 FROM km.wiki_attachments
  WHERE tenant_id=NEW.tenant_id AND page_id=NEW.page_id AND scan_state='clean' AND superseded_at IS NULL;
 RETURN NEW;
END $$;

-- The worker finds tenants with work here. Only the identifier is stored.
CREATE FUNCTION km.ingest_register_source() RETURNS trigger
 LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog,pg_temp AS $$
BEGIN
 INSERT INTO km.ingest_tenants VALUES(NEW.tenant_id) ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION km.ingest_register_source() FROM PUBLIC;
CREATE TRIGGER ingest_register_source AFTER INSERT ON km.ingest_sources
 FOR EACH ROW WHEN (NEW.direct) EXECUTE FUNCTION km.ingest_register_source();
