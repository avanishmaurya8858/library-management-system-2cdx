ALTER TABLE notification.inbox
  ADD COLUMN fine_id uuid,
  ADD COLUMN amount_paise integer CHECK (amount_paise > 0);
