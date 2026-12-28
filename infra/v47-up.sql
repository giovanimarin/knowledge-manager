-- Text of each published version, so two versions can be compared after the
-- index keeps only the newest one. It leaves together with its publication.
CREATE TABLE km.knowledge_versions (
 tenant_id uuid NOT NULL, page_id uuid NOT NULL, publication_id uuid NOT NULL,
 -- An unreadable version stays registered, so it is not tried again forever.
 readable boolean NOT NULL,
 PRIMARY KEY(tenant_id,page_id,publication_id),
 FOREIGN KEY(tenant_id,page_id,publication_id) REFERENCES km.editor_publications ON DELETE CASCADE
);
CREATE TABLE km.knowledge_version_parts (
 tenant_id uuid NOT NULL, page_id uuid NOT NULL, publication_id uuid NOT NULL, ordinal integer NOT NULL,
 section text[] NOT NULL, content text NOT NULL, attachment_id uuid,
 PRIMARY KEY(tenant_id,page_id,publication_id,ordinal),
 FOREIGN KEY(tenant_id,page_id,publication_id) REFERENCES km.knowledge_versions ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,page_id,attachment_id) REFERENCES km.wiki_attachments(tenant_id,page_id,id) ON DELETE CASCADE
);
CREATE INDEX ON km.knowledge_version_parts(tenant_id,page_id,attachment_id) WHERE attachment_id IS NOT NULL;
CREATE INDEX ON km.editor_publications(tenant_id,page_id,withdrawn_at);

-- What people decided about a document. Without a mark, the published document
-- is the current knowledge. A replaced document keeps its mark when the one that
-- replaced it is erased, so old knowledge never returns by itself.
CREATE TABLE km.knowledge_marks (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(),
 page_id uuid NOT NULL, state text NOT NULL CHECK(state IN ('replaced','conflict')),
 other_id uuid, marked_by uuid NOT NULL, marked_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,page_id) REFERENCES km.wiki_pages ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,other_id) REFERENCES km.wiki_pages ON DELETE SET NULL (other_id),
 FOREIGN KEY(tenant_id,marked_by) REFERENCES km.memberships,
 CHECK(page_id<>other_id)
);
CREATE UNIQUE INDEX knowledge_marks_replaced ON km.knowledge_marks(tenant_id,page_id) WHERE state='replaced';
CREATE UNIQUE INDEX knowledge_marks_conflict ON km.knowledge_marks
 (tenant_id,least(page_id,other_id),greatest(page_id,other_id)) WHERE state='conflict' AND other_id IS NOT NULL;
CREATE INDEX knowledge_marks_other ON km.knowledge_marks(tenant_id,other_id);

DO $$
DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['knowledge_versions','knowledge_version_parts','knowledge_marks'] LOOP
  EXECUTE format('ALTER TABLE km.%I ENABLE ROW LEVEL SECURITY',relation);
  EXECUTE format('ALTER TABLE km.%I FORCE ROW LEVEL SECURITY',relation);
  EXECUTE format('CREATE POLICY tenant_scope ON km.%I USING (tenant_id=nullif(current_setting(''km.tenant_id'',true),'''')::uuid)
   WITH CHECK (tenant_id=nullif(current_setting(''km.tenant_id'',true),'''')::uuid)',relation);
  EXECUTE format('REVOKE ALL ON km.%I FROM PUBLIC',relation);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON km.%I TO km_app',relation);
 END LOOP;
END $$;
