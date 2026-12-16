CREATE TABLE IF NOT EXISTS match_day_inventory (
  match_day_id BIGINT UNSIGNED NOT NULL,
  category ENUM('Gallery', 'Chair', 'VIP') NOT NULL,
  capacity INT UNSIGNED NOT NULL,
  printed_reserved INT UNSIGNED NOT NULL DEFAULT 0,
  daily_price_paise INT UNSIGNED NOT NULL,
  daily_sales_open BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (match_day_id, category),
  FOREIGN KEY (match_day_id) REFERENCES match_days(id),
  CHECK (printed_reserved <= capacity),
  CHECK (daily_price_paise > 0)
);

CREATE TABLE IF NOT EXISTS season_products (
  tournament_id BIGINT UNSIGNED NOT NULL,
  category ENUM('Gallery', 'Chair', 'VIP') NOT NULL,
  price_paise INT UNSIGNED NOT NULL,
  sales_open BOOLEAN NOT NULL DEFAULT FALSE,
  PRIMARY KEY (tournament_id, category),
  FOREIGN KEY (tournament_id) REFERENCES tournaments(id),
  CHECK (price_paise > 0)
);
