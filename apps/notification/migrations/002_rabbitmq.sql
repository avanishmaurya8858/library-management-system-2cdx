-- Preserve earlier dead letters and their original coordinates for replay.
ALTER TABLE notification.dead_letters
  RENAME COLUMN topic TO source;
ALTER TABLE notification.dead_letters
  ALTER COLUMN partition_id DROP NOT NULL,
  ALTER COLUMN source_offset DROP NOT NULL,
  ADD COLUMN delivery_key text;
CREATE UNIQUE INDEX dead_letter_delivery ON notification.dead_letters(source, delivery_key);
