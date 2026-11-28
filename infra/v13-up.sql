ALTER TABLE km.ingest_origin_acl ADD COLUMN proof_mode text NOT NULL DEFAULT 'existing'
 CHECK (proof_mode IN ('existing','native-private'));
ALTER TABLE km.ingest_objects ADD COLUMN proof_required boolean NOT NULL DEFAULT false;
