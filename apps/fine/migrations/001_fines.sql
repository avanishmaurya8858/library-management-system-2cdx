-- Record on-time returns too, so a later duplicate cannot change their outcome.
CREATE TABLE fine.processed_returns (
  event_id uuid PRIMARY KEY,
  loan_id uuid NOT NULL UNIQUE
);

-- Each debit is an unpaid fine. Only an explicit demo seed has no source loan.
CREATE TABLE fine.ledger (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  member_id uuid NOT NULL,
  loan_id uuid UNIQUE REFERENCES fine.processed_returns(loan_id),
  amount_paise integer NOT NULL CHECK (amount_paise > 0),
  assessed_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX one_demo_balance ON fine.ledger(member_id) WHERE loan_id IS NULL;
CREATE INDEX member_ledger ON fine.ledger(member_id, assessed_at DESC, id);

CREATE TABLE fine.outbox (
  event_id uuid PRIMARY KEY,
  fine_id uuid NOT NULL UNIQUE REFERENCES fine.ledger(id) ON DELETE CASCADE,
  event jsonb NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  next_attempt timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz
);
CREATE INDEX fine_pending ON fine.outbox(next_attempt, event_id) WHERE sent_at IS NULL;
