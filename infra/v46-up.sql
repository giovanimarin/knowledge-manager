-- Remembers which file a restriction belonged to after its document is erased.
-- The same file may come back when the origin returns or is connected again.
CREATE TABLE km.ingest_restricted_files (
 tenant_id uuid NOT NULL REFERENCES km.organizations(tenant_id),
 space_id uuid NOT NULL,
 provider text NOT NULL,
 target text NOT NULL,
 remote_key text NOT NULL,
 -- Published and pending contents, to recognize the file under another name.
 versions text[] NOT NULL,
 page_id uuid NOT NULL,
 -- The newest document that received the restriction. When the one with the same
 -- file name is erased, its own state replaces this record.
 inherited_by uuid,
 PRIMARY KEY(tenant_id,page_id),
 FOREIGN KEY(tenant_id,page_id) REFERENCES km.identity_resources(tenant_id,id)
);
CREATE INDEX ingest_restricted_files_key ON km.ingest_restricted_files(tenant_id,space_id,provider,target);
ALTER TABLE km.ingest_restricted_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE km.ingest_restricted_files FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_scope ON km.ingest_restricted_files
 USING (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid)
 WITH CHECK (tenant_id=nullif(current_setting('km.tenant_id',true),'')::uuid);
REVOKE ALL ON km.ingest_restricted_files FROM PUBLIC;
GRANT SELECT,INSERT,UPDATE,DELETE ON km.ingest_restricted_files TO km_app;

-- Words of each excerpt, stored once instead of computed in every search.
ALTER TABLE km.ingest_chunks ADD COLUMN words tsvector
 GENERATED ALWAYS AS (to_tsvector('simple'::regconfig,content)) STORED;
