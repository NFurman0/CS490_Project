CREATE TYPE qa_outcome AS ENUM (
  'grounded_answer',
  'insufficient_evidence',
  'out_of_scope_refusal',
  'no_review_data'
);

ALTER TABLE reviews
  ADD CONSTRAINT reviews_id_target_id_key UNIQUE (id, target_id);

CREATE TABLE qa_exchanges (
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  target_id UUID NOT NULL,
  question TEXT NOT NULL,
  answer TEXT NOT NULL,
  outcome qa_outcome NOT NULL,
  review_count INTEGER NOT NULL,
  reviews_used INTEGER NOT NULL,
  context_truncated BOOLEAN NOT NULL,
  created_at TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT qa_exchanges_pkey PRIMARY KEY (id),
  CONSTRAINT qa_exchanges_target_id_fkey FOREIGN KEY (target_id)
    REFERENCES analysis_targets(id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT qa_exchanges_id_target_id_key UNIQUE (id, target_id)
);

CREATE INDEX qa_exchanges_target_id_created_at_idx
  ON qa_exchanges(target_id, created_at DESC);

CREATE TABLE qa_exchange_reviews (
  qa_exchange_id UUID NOT NULL,
  target_id UUID NOT NULL,
  review_id UUID NOT NULL,
  position INTEGER NOT NULL,
  cited BOOLEAN NOT NULL DEFAULT FALSE,
  excerpt TEXT,
  excerpt_truncated BOOLEAN,
  quote_verified BOOLEAN,
  CONSTRAINT qa_exchange_reviews_pkey PRIMARY KEY (qa_exchange_id, review_id),
  CONSTRAINT qa_exchange_reviews_qa_exchange_id_position_key
    UNIQUE (qa_exchange_id, position),
  CONSTRAINT qa_exchange_reviews_qa_exchange_id_target_id_fkey
    FOREIGN KEY (qa_exchange_id, target_id)
    REFERENCES qa_exchanges(id, target_id) ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT qa_exchange_reviews_review_id_target_id_fkey
    FOREIGN KEY (review_id, target_id)
    REFERENCES reviews(id, target_id) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX qa_exchange_reviews_review_id_idx ON qa_exchange_reviews(review_id);
