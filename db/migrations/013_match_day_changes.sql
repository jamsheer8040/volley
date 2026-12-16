-- The date a match day had before it was rescheduled.
ALTER TABLE match_days ADD COLUMN previous_date DATE;
-- The cancelled day a ticket came from, and when staff opened the message telling the customer.
ALTER TABLE checkout_hold_days
  ADD COLUMN moved_from BIGINT UNSIGNED,
  ADD COLUMN notified_at DATETIME(3),
  ADD FOREIGN KEY (moved_from) REFERENCES match_days(id);
