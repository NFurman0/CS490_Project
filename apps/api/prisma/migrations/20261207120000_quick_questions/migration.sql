-- Nullable with no default: existing users start as not set up.
ALTER TABLE users
  ADD COLUMN quick_questions_set_up_at TIMESTAMPTZ(3);

CREATE TABLE quick_questions (
  id UUID NOT NULL DEFAULT gen_random_uuid(),
  owner_id UUID NOT NULL,
  text TEXT NOT NULL,
  position INTEGER NOT NULL,
  CONSTRAINT quick_questions_pkey PRIMARY KEY (id),
  CONSTRAINT quick_questions_owner_id_fkey FOREIGN KEY (owner_id)
    REFERENCES users(id) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE UNIQUE INDEX quick_questions_owner_id_position_key
  ON quick_questions(owner_id, position);
