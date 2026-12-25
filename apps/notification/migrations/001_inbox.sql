CREATE TABLE notification.inbox (
  event_id uuid NOT NULL,
  recipient uuid NOT NULL,
  correlation_id text NOT NULL,
  kind text NOT NULL,
  loan_id uuid NOT NULL,
  copy_id text NOT NULL,
  occurred_at timestamptz NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (recipient,event_id)
);
CREATE INDEX inbox_recent ON notification.inbox(recipient,received_at DESC,event_id);

CREATE TABLE notification.dead_letters (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  topic text NOT NULL,
  partition_id integer NOT NULL,
  source_offset bigint NOT NULL,
  message_key bytea,
  payload bytea,
  reason text NOT NULL,
  failed_at timestamptz NOT NULL DEFAULT now(),
  replayed_at timestamptz,
  UNIQUE(topic,partition_id,source_offset)
);
