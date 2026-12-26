-- Retain only the event facts required for deduplication and replay.
CREATE TABLE report.events (
  event_id uuid PRIMARY KEY,
  day date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('LoanOpened.v1','LoanReturned.v1','FineAssessed.v1')),
  amount_paise bigint NOT NULL,
  CHECK (CASE WHEN kind = 'FineAssessed.v1' THEN amount_paise > 0 ELSE amount_paise = 0 END)
);

CREATE TABLE report.daily (
  day date PRIMARY KEY,
  loans bigint NOT NULL CHECK (loans >= 0),
  returns bigint NOT NULL CHECK (returns >= 0),
  assessed_paise bigint NOT NULL CHECK (assessed_paise >= 0)
);
