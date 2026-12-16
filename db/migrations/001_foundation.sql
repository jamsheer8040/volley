CREATE TABLE IF NOT EXISTS staff (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  email VARCHAR(254) NOT NULL UNIQUE,
  password_hash VARCHAR(255) NOT NULL,
  role ENUM('ADMIN', 'SCANNER') NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE
);

CREATE TABLE IF NOT EXISTS staff_sessions (
  token_hash BINARY(32) PRIMARY KEY,
  staff_id BIGINT UNSIGNED NOT NULL,
  expires_at DATETIME NOT NULL,
  INDEX (expires_at),
  FOREIGN KEY (staff_id) REFERENCES staff(id) ON DELETE CASCADE
);

CREATE TABLE IF NOT EXISTS staff_login_limits (
  identity_hash BINARY(32) PRIMARY KEY,
  attempt_count INT UNSIGNED NOT NULL,
  expires_at DATETIME NOT NULL,
  INDEX (expires_at)
);

CREATE TABLE IF NOT EXISTS tournaments (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(160) NOT NULL,
  venue VARCHAR(200) NOT NULL,
  time_zone VARCHAR(100) NOT NULL,
  start_date DATE NOT NULL,
  end_date DATE NOT NULL,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  active_slot TINYINT GENERATED ALWAYS AS (CASE WHEN active THEN 1 ELSE NULL END) STORED UNIQUE,
  CHECK (end_date >= start_date)
);

CREATE TABLE IF NOT EXISTS match_days (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  tournament_id BIGINT UNSIGNED NOT NULL,
  local_date DATE NOT NULL,
  gate_open TIME,
  gate_close TIME,
  status ENUM('DRAFT', 'PUBLISHED', 'CANCELLED') NOT NULL DEFAULT 'DRAFT',
  schedule_note VARCHAR(500),
  UNIQUE (tournament_id, local_date),
  FOREIGN KEY (tournament_id) REFERENCES tournaments(id),
  CHECK (gate_open IS NULL OR gate_close IS NULL OR gate_open < gate_close)
);
