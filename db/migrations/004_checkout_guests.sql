CREATE TABLE IF NOT EXISTS checkout_guests (
  hold_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  name VARCHAR(120) NOT NULL,
  mobile VARCHAR(16) NOT NULL,
  email VARCHAR(254) NOT NULL,
  policy_version VARCHAR(40) NOT NULL,
  accepted_at DATETIME(3) NOT NULL,
  FOREIGN KEY (hold_id) REFERENCES checkout_holds(id) ON DELETE CASCADE
);
