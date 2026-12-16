ALTER TABLE staff MODIFY role ENUM('ADMIN', 'SCANNER', 'ISSUER') NOT NULL;

-- ONLINE sends customers to the payment gateway. WHATSAPP saves the order for staff to settle by hand.
ALTER TABLE tournaments
  ADD COLUMN order_mode ENUM('ONLINE', 'WHATSAPP') NOT NULL DEFAULT 'ONLINE',
  ADD COLUMN whatsapp_number VARCHAR(15),
  ADD COLUMN upi_id VARCHAR(100),
  ADD COLUMN upi_name VARCHAR(100),
  ADD CHECK (order_mode <> 'WHATSAPP' OR whatsapp_number IS NOT NULL);

ALTER TABLE bookings
  MODIFY status ENUM('PENDING_PAYMENT', 'PAID', 'PAYMENT_EXCEPTION', 'CANCELLED') NOT NULL DEFAULT 'PENDING_PAYMENT',
  ADD COLUMN channel ENUM('ONLINE', 'WHATSAPP', 'OFFICE') NOT NULL DEFAULT 'ONLINE';

-- Payments that staff received directly. active_reference is cleared when the sale is cancelled,
-- so a corrected sale can use the same bank reference while no two live sales can share one.
ALTER TABLE payments
  ADD COLUMN recorded_by BIGINT UNSIGNED,
  ADD COLUMN bank_reference VARCHAR(30) CHARACTER SET ascii COLLATE ascii_bin,
  ADD COLUMN active_reference VARCHAR(30) CHARACTER SET ascii COLLATE ascii_bin UNIQUE,
  ADD FOREIGN KEY (recorded_by) REFERENCES staff(id);
