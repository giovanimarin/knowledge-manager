ALTER TABLE km.channel_confirmations
 ALTER COLUMN conversation_id DROP NOT NULL,
 ADD COLUMN review_page_id uuid,
 ADD COLUMN review_id uuid,
 ADD COLUMN approved boolean,
 ADD CHECK (
  (conversation_id IS NOT NULL AND review_page_id IS NULL AND review_id IS NULL AND approved IS NULL)
  OR (conversation_id IS NULL AND review_page_id IS NOT NULL AND review_id IS NOT NULL AND approved IS NOT NULL)
 );
