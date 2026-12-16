CREATE TABLE IF NOT EXISTS checkout_holds (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  tournament_id BIGINT UNSIGNED NOT NULL,
  category ENUM('Gallery', 'Chair', 'VIP') NOT NULL,
  ticket_type ENUM('daily', 'season') NOT NULL,
  quantity SMALLINT UNSIGNED NOT NULL,
  unit_price_paise INT UNSIGNED NOT NULL,
  requested_date DATE,
  expires_at DATETIME(3) NOT NULL,
  INDEX (tournament_id, expires_at),
  FOREIGN KEY (tournament_id) REFERENCES tournaments(id),
  CHECK (quantity BETWEEN 1 AND 99),
  CHECK ((ticket_type = 'daily' AND requested_date IS NOT NULL) OR
         (ticket_type = 'season' AND requested_date IS NULL))
);

CREATE TABLE IF NOT EXISTS checkout_hold_days (
  hold_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  match_day_id BIGINT UNSIGNED NOT NULL,
  PRIMARY KEY (hold_id, match_day_id),
  INDEX (match_day_id, hold_id),
  FOREIGN KEY (hold_id) REFERENCES checkout_holds(id) ON DELETE CASCADE,
  FOREIGN KEY (match_day_id) REFERENCES match_days(id)
);
