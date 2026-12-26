-- Keep counts and outcomes, never questions, model text or access credentials.
CREATE TABLE search.ask_usage (
  id uuid PRIMARY KEY,
  member_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT statement_timestamp(),
  reserved integer NOT NULL CHECK (reserved > 0),
  input_tokens integer CHECK (input_tokens >= 0),
  output_tokens integer CHECK (output_tokens >= 0),
  outcome text NOT NULL DEFAULT 'pending'
    CHECK (outcome IN ('pending','answered','abstained','failed','cancelled','timeout')),
  CHECK ((outcome = 'pending' AND input_tokens IS NULL AND output_tokens IS NULL)
      OR (outcome <> 'pending' AND input_tokens IS NOT NULL AND output_tokens IS NOT NULL
          AND input_tokens + output_tokens <= reserved))
);
CREATE INDEX ask_usage_window ON search.ask_usage(member_id, started_at);
