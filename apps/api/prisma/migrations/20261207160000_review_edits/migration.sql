-- Existing runs have an unknown edit count; new attempts write zero or more.
ALTER TABLE ingestion_runs ADD COLUMN edited_count INTEGER;

ALTER TABLE reviews
  ADD COLUMN was_edited BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN last_edited_at TIMESTAMPTZ(3);

-- A historical verified excerpt absent from its linked review proves a change.
-- This is only a best-effort backfill: uncited or unchanged excerpts cannot
-- establish whether the review was edited before tracking existed.
UPDATE reviews r SET was_edited = TRUE
WHERE EXISTS (
  SELECT 1 FROM qa_exchange_reviews q
  WHERE q.review_id = r.id AND q.target_id = r.target_id
    AND q.excerpt IS NOT NULL AND strpos(r.text, q.excerpt) = 0
);
