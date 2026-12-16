CREATE TABLE IF NOT EXISTS admissions (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  ticket_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  match_day_id BIGINT UNSIGNED NOT NULL,
  -- 0 for a daily ticket (one entry in total), the match day for a season pass (one entry per day).
  entry_scope BIGINT UNSIGNED NOT NULL,
  staff_id BIGINT UNSIGNED NOT NULL,
  method ENUM('QR', 'CODE') NOT NULL,
  request_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin NOT NULL UNIQUE,
  admitted_at DATETIME(3) NOT NULL,
  UNIQUE (ticket_id, entry_scope),
  INDEX (match_day_id),
  FOREIGN KEY (ticket_id) REFERENCES tickets(id),
  FOREIGN KEY (match_day_id) REFERENCES match_days(id),
  FOREIGN KEY (staff_id) REFERENCES staff(id),
  CHECK (entry_scope IN (0, match_day_id))
);

CREATE TABLE IF NOT EXISTS scan_attempts (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT UNSIGNED NOT NULL,
  ticket_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin,
  method ENUM('QR', 'CODE') NOT NULL,
  result VARCHAR(20) NOT NULL,
  scanned_at DATETIME(3) NOT NULL,
  INDEX (staff_id, id),
  FOREIGN KEY (staff_id) REFERENCES staff(id),
  FOREIGN KEY (ticket_id) REFERENCES tickets(id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  staff_id BIGINT UNSIGNED NOT NULL,
  action VARCHAR(60) NOT NULL,
  details JSON NOT NULL,
  created_at DATETIME(3) NOT NULL,
  FOREIGN KEY (staff_id) REFERENCES staff(id)
);

ALTER TABLE tournaments ADD COLUMN manual_code_enabled BOOLEAN NOT NULL DEFAULT FALSE;
