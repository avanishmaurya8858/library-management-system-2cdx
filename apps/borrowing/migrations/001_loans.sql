CREATE TABLE borrowing.copies (
  id text PRIMARY KEY,
  book_id text NOT NULL
);

CREATE TABLE borrowing.loans (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  copy_id text NOT NULL REFERENCES borrowing.copies(id),
  member_id uuid NOT NULL,
  borrowed_at timestamptz NOT NULL,
  due_at timestamptz NOT NULL,
  returned_at timestamptz
);

CREATE UNIQUE INDEX one_open_loan_per_copy
  ON borrowing.loans(copy_id) WHERE returned_at IS NULL;

CREATE INDEX open_loans_by_member
  ON borrowing.loans(member_id, due_at, id) WHERE returned_at IS NULL;

CREATE TABLE borrowing.idempotency (
  member_id uuid NOT NULL,
  operation text NOT NULL,
  key text NOT NULL,
  request jsonb NOT NULL,
  status smallint NOT NULL,
  response jsonb NOT NULL,
  PRIMARY KEY (member_id, operation, key)
);
