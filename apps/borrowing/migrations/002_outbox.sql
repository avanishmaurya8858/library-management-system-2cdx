CREATE TABLE borrowing.outbox (
  event_id uuid PRIMARY KEY,
  loan_id uuid NOT NULL REFERENCES borrowing.loans(id) ON DELETE CASCADE,
  version integer NOT NULL,
  event jsonb NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  UNIQUE (loan_id, version)
);
CREATE INDEX outbox_pending ON borrowing.outbox(next_attempt, event_id) WHERE sent_at IS NULL;
