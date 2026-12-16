CREATE TABLE IF NOT EXISTS payments (
  id VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  hold_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  amount_paise BIGINT UNSIGNED NOT NULL,
  currency CHAR(3) NOT NULL,
  status VARCHAR(20) NOT NULL,
  method VARCHAR(20),
  issue ENUM('AMOUNT_MISMATCH', 'SOLD_OUT', 'DATE_PASSED', 'EXTRA_CHARGE'),
  provider_created_at DATETIME NOT NULL,
  recorded_at DATETIME(3) NOT NULL,
  INDEX (issue),
  FOREIGN KEY (hold_id) REFERENCES bookings(hold_id)
);

CREATE TABLE IF NOT EXISTS tickets (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  hold_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  sequence SMALLINT UNSIGNED NOT NULL,
  qr_hash BINARY(32) NOT NULL UNIQUE,
  code_attempt TINYINT UNSIGNED NOT NULL,
  code_hash BINARY(32) NOT NULL UNIQUE,
  status ENUM('VALID', 'BLOCKED') NOT NULL DEFAULT 'VALID',
  issued_at DATETIME(3) NOT NULL,
  UNIQUE (hold_id, sequence),
  FOREIGN KEY (hold_id) REFERENCES bookings(hold_id)
);

ALTER TABLE bookings
  ADD COLUMN gateway_order_id VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin UNIQUE,
  ADD COLUMN fulfilled_payment_id VARCHAR(40) CHARACTER SET ascii COLLATE ascii_bin UNIQUE;
