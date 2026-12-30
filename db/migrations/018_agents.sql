-- Agents who sell the printed paper coupons. These coupons are separate from the QR tickets, and the gate scanner does not know them.
CREATE TABLE IF NOT EXISTS agent_leaders (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(100) NOT NULL UNIQUE,
  mobile VARCHAR(20)
);

CREATE TABLE IF NOT EXISTS agents (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  leader_id BIGINT UNSIGNED NOT NULL,
  name VARCHAR(100) NOT NULL,
  mobile VARCHAR(20),
  UNIQUE (leader_id, name),
  FOREIGN KEY (leader_id) REFERENCES agent_leaders(id)
);

-- Each price has its own books and its own coupon numbers, both starting from 1.
CREATE TABLE IF NOT EXISTS agent_books (
  id BIGINT UNSIGNED AUTO_INCREMENT PRIMARY KEY,
  agent_id BIGINT UNSIGNED NOT NULL,
  price_paise INT UNSIGNED NOT NULL,
  number INT UNSIGNED NOT NULL,
  first_coupon INT UNSIGNED NOT NULL,
  last_coupon INT UNSIGNED NOT NULL,
  UNIQUE (price_paise, number),
  FOREIGN KEY (agent_id) REFERENCES agents(id),
  CHECK (last_coupon >= first_coupon)
);

CREATE TABLE IF NOT EXISTS agent_sold_coupons (
  book_id BIGINT UNSIGNED NOT NULL,
  coupon INT UNSIGNED NOT NULL,
  PRIMARY KEY (book_id, coupon),
  FOREIGN KEY (book_id) REFERENCES agent_books(id)
);

-- The page makes the id, so sending the same payment twice saves it once.
CREATE TABLE IF NOT EXISTS agent_payments (
  id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin PRIMARY KEY,
  agent_id BIGINT UNSIGNED NOT NULL,
  amount_paise INT UNSIGNED NOT NULL,
  note VARCHAR(120) NOT NULL DEFAULT '',
  staff_id BIGINT UNSIGNED NOT NULL,
  received_at DATETIME(3) NOT NULL,
  INDEX (agent_id, received_at),
  FOREIGN KEY (agent_id) REFERENCES agents(id),
  FOREIGN KEY (staff_id) REFERENCES staff(id)
);
