CREATE TABLE catalog.books (
  id text PRIMARY KEY CHECK (id ~ '^b[0-9]{1,32}$'),
  title text NOT NULL CHECK (btrim(title) <> ''),
  author text NOT NULL CHECK (btrim(author) <> ''),
  summary text NOT NULL CHECK (btrim(summary) <> ''),
  revision integer NOT NULL DEFAULT 1 CHECK (revision > 0)
);
