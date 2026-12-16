CREATE TABLE IF NOT EXISTS bookings (
  hold_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  reference CHAR(10) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  access_hash BINARY(32) NOT NULL UNIQUE,
  amount_paise BIGINT UNSIGNED NOT NULL,
  currency CHAR(3) NOT NULL DEFAULT 'INR',
  status ENUM('PENDING_PAYMENT', 'PAID', 'PAYMENT_EXCEPTION') NOT NULL DEFAULT 'PENDING_PAYMENT',
  created_at DATETIME(3) NOT NULL,
  paid_at DATETIME(3),
  INDEX (status, created_at),
  FOREIGN KEY (hold_id) REFERENCES checkout_holds(id),
  CHECK (amount_paise > 0),
  CHECK (status <> 'PAID' OR paid_at IS NOT NULL)
);

RENAME TABLE staff_login_limits TO attempt_limits;
