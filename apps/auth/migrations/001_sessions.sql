CREATE TABLE auth.accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  email text NOT NULL UNIQUE CHECK (email = lower(email)),
  password_hash text NOT NULL,
  role text NOT NULL DEFAULT 'member' CHECK (role IN ('member', 'librarian'))
);

-- Each login starts an independent refresh family with an absolute lifetime.
CREATE TABLE auth.sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  account_id uuid NOT NULL REFERENCES auth.accounts(id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
  revoked_at timestamptz
);
CREATE INDEX sessions_account ON auth.sessions(account_id);

CREATE TABLE auth.refresh_tokens (
  digest bytea PRIMARY KEY,
  session_id uuid NOT NULL REFERENCES auth.sessions(id) ON DELETE CASCADE,
  used_at timestamptz
);
CREATE UNIQUE INDEX one_unused_refresh ON auth.refresh_tokens(session_id) WHERE used_at IS NULL;
CREATE INDEX refresh_session ON auth.refresh_tokens(session_id);
