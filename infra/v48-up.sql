-- Questions without an answer that somebody chose to send. Nothing gets here
-- from a conversation by itself. The state of a gap comes from its document:
-- without one it is open, unpublished it waits for approval, published it is
-- answered. Only what people decided apart from that is stored.
CREATE TABLE km.knowledge_gaps (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(),
 space_id uuid NOT NULL,
 assignee_id uuid, page_id uuid, answered_by uuid,
 returned_note text, dismissed_at timestamptz, dismissed_note text,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,id),
 FOREIGN KEY(tenant_id,space_id) REFERENCES km.wiki_spaces(tenant_id,id) ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,assignee_id) REFERENCES km.memberships,
 FOREIGN KEY(tenant_id,answered_by) REFERENCES km.memberships,
 -- An erased document leaves the question open again.
 FOREIGN KEY(tenant_id,page_id) REFERENCES km.wiki_pages(tenant_id,id) ON DELETE SET NULL (page_id)
);
CREATE UNIQUE INDEX knowledge_gaps_page ON km.knowledge_gaps(tenant_id,page_id) WHERE page_id IS NOT NULL;
CREATE INDEX knowledge_gaps_space ON km.knowledge_gaps(tenant_id,space_id);
CREATE TABLE km.knowledge_gap_questions (
 tenant_id uuid NOT NULL, id uuid NOT NULL DEFAULT gen_random_uuid(),
 gap_id uuid NOT NULL, member_id uuid NOT NULL, turn_id uuid, content text NOT NULL,
 -- Meaning of the question, comparable only under the same profile.
 profile text, embedding public.vector,
 created_at timestamptz NOT NULL DEFAULT clock_timestamp(),
 PRIMARY KEY(tenant_id,id), UNIQUE(tenant_id,turn_id),
 FOREIGN KEY(tenant_id,gap_id) REFERENCES km.knowledge_gaps ON DELETE CASCADE,
 FOREIGN KEY(tenant_id,member_id) REFERENCES km.memberships,
 FOREIGN KEY(tenant_id,turn_id) REFERENCES km.conversation_turns(tenant_id,id) ON DELETE SET NULL (turn_id)
);
CREATE INDEX knowledge_gap_questions_gap ON km.knowledge_gap_questions(tenant_id,gap_id);
CREATE INDEX knowledge_gap_questions_member ON km.knowledge_gap_questions(tenant_id,member_id);

DO $$
DECLARE relation text;
BEGIN
 FOREACH relation IN ARRAY ARRAY['knowledge_gaps','knowledge_gap_questions'] LOOP
  EXECUTE format('ALTER TABLE km.%I ENABLE ROW LEVEL SECURITY',relation);
  EXECUTE format('ALTER TABLE km.%I FORCE ROW LEVEL SECURITY',relation);
  EXECUTE format('CREATE POLICY tenant_scope ON km.%I USING (tenant_id=nullif(current_setting(''km.tenant_id'',true),'''')::uuid)
   WITH CHECK (tenant_id=nullif(current_setting(''km.tenant_id'',true),'''')::uuid)',relation);
  EXECUTE format('REVOKE ALL ON km.%I FROM PUBLIC',relation);
  EXECUTE format('GRANT SELECT,INSERT,UPDATE,DELETE ON km.%I TO km_app',relation);
 END LOOP;
END $$;

-- Comparing questions uses the local model and is measured apart from answers.
ALTER TABLE km.knowledge_usage_daily DROP CONSTRAINT knowledge_usage_daily_operation_check;
ALTER TABLE km.knowledge_usage_daily ADD CONSTRAINT knowledge_usage_daily_operation_check
 CHECK(operation IN ('search','answer','grouping'));
