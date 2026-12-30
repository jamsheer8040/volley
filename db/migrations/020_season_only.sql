-- Off means the event sells season tickets only. January starts with it off, and admins switch it in Tournament setup.
ALTER TABLE tournaments ADD COLUMN daily_tickets BOOLEAN NOT NULL DEFAULT TRUE;
UPDATE tournaments SET daily_tickets = FALSE WHERE kind = 'REAL';
-- Each day still needs its number of seats, but no daily price.
ALTER TABLE match_day_inventory MODIFY daily_price_paise INT UNSIGNED;

-- Money the agent paid when the ticket was issued. Cancelling that booking removes it.
ALTER TABLE agent_payments
  ADD COLUMN hold_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin UNIQUE,
  ADD FOREIGN KEY (hold_id) REFERENCES bookings(hold_id);
