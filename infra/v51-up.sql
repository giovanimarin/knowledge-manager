-- A short form of each vector. It chooses the closest excerpts of a large base
-- quickly, and only those are compared by their complete vectors.
ALTER TABLE km.ingest_vectors ADD COLUMN bits bit varying
 GENERATED ALWAYS AS (public.binary_quantize(embedding)) STORED;
