-- Files of any size. They arrive in parts, are read in slices and their
-- preparation is recorded, so that people can follow it.
CREATE TABLE km.knowledge_uploads (
 tenant_id uuid NOT NULL REFERENCES km.organizations(tenant_id), id uuid NOT NULL,
 space_id uuid NOT NULL, member_id uuid NOT NULL,
 name text NOT NULL,
 -- Tells whether a file chosen again is the one that was interrupted.
 modified bigint NOT NULL, size bigint NOT NULL CHECK(size>0),
 received bigint NOT NULL DEFAULT 0 CHECK(received BETWEEN 0 AND size),
 created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,space_id,member_id,name),
 FOREIGN KEY(tenant_id,space_id) REFERENCES km.wiki_spaces(tenant_id,id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,member_id) REFERENCES km.memberships(tenant_id,id)
);
-- The worker visits the organization to erase what was abandoned.
CREATE TRIGGER ingest_register_upload AFTER INSERT ON km.knowledge_uploads
 FOR EACH ROW EXECUTE FUNCTION km.ingest_register_source();

-- Text of a file being prepared. It is erased once the search has it.
CREATE TABLE km.ingest_readings (
 tenant_id uuid NOT NULL, page_id uuid NOT NULL, attachment_id uuid NOT NULL,
 -- Where a file that can be read from the middle continues, such as a page.
 position bigint NOT NULL DEFAULT 0,
 slices integer NOT NULL DEFAULT 0, characters bigint NOT NULL DEFAULT 0,
 unread integer NOT NULL DEFAULT 0, finished_at timestamptz,
 PRIMARY KEY(tenant_id,attachment_id),
 FOREIGN KEY(tenant_id,page_id,attachment_id) REFERENCES km.wiki_attachments(tenant_id,page_id,id) ON DELETE CASCADE
);
CREATE TABLE km.ingest_slices (
 tenant_id uuid NOT NULL, attachment_id uuid NOT NULL, ordinal integer NOT NULL,
 base bigint NOT NULL, content text NOT NULL, marks jsonb NOT NULL,
 PRIMARY KEY(tenant_id,attachment_id,ordinal),
 FOREIGN KEY(tenant_id,attachment_id) REFERENCES km.ingest_readings(tenant_id,attachment_id) ON DELETE CASCADE
);

-- What was done with each version of a file. Only numbers, never content.
CREATE TABLE km.ingest_progress (
 tenant_id uuid NOT NULL, source_id uuid NOT NULL, remote_key text NOT NULL, attachment_id uuid NOT NULL,
 stage text NOT NULL CHECK(stage IN ('receive','check','read','split','meaning')),
 done bigint NOT NULL DEFAULT 0, total bigint, unit text NOT NULL CHECK(unit IN ('bytes','pages','excerpts')),
 started_at timestamptz NOT NULL DEFAULT clock_timestamp(), finished_at timestamptz,
 PRIMARY KEY(tenant_id,attachment_id,stage),
 FOREIGN KEY(tenant_id,source_id,remote_key) REFERENCES km.ingest_objects(tenant_id,source_id,remote_key) ON DELETE CASCADE
);
CREATE INDEX ingest_progress_file ON km.ingest_progress(tenant_id,source_id,remote_key);

DO $$
DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['knowledge_uploads','ingest_readings','ingest_slices','ingest_progress'] LOOP
  EXECUTE format('ALTER TABLE km.%I ENABLE ROW LEVEL SECURITY',relation);
  EXECUTE format('ALTER TABLE km.%I FORCE ROW LEVEL SECURITY',relation);
  EXECUTE format('CREATE POLICY tenant_scope ON km.%I USING (tenant_id=nullif(current_setting(''km.tenant_id'',true),'''')::uuid) WITH CHECK (tenant_id=nullif(current_setting(''km.tenant_id'',true),'''')::uuid)',relation);
  EXECUTE format('REVOKE ALL ON km.%I FROM PUBLIC',relation);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON km.%I TO km_app',relation);
 END LOOP;
END $$;

-- An excerpt answers by its words as soon as it is read. The vector, which
-- takes much longer to prepare, comes later.
ALTER TABLE km.ingest_chunks DROP CONSTRAINT ingest_chunks_tenant_id_profile_digest_fkey;
CREATE INDEX ingest_chunks_words ON km.ingest_chunks USING gin(words);

-- Size of the text of a version. Very long ones are not compared.
ALTER TABLE km.knowledge_versions ADD COLUMN characters bigint NOT NULL DEFAULT 0;
