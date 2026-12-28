-- Who wrote the answer, kept when retention erases the versions of the text.
-- Nobody approves an answer they wrote where somebody else has to approve it.
ALTER TABLE km.knowledge_gaps ADD COLUMN authors uuid[] NOT NULL DEFAULT '{}';
