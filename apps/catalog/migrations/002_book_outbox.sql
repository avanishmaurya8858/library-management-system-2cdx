CREATE TABLE catalog.outbox (
  event_id uuid PRIMARY KEY,
  book_id text NOT NULL REFERENCES catalog.books(id) ON DELETE CASCADE,
  version integer NOT NULL CHECK (version > 0),
  event jsonb NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  UNIQUE (book_id, version)
);

CREATE INDEX catalog_pending ON catalog.outbox(next_attempt, event_id) WHERE sent_at IS NULL;
