-- The booking whose QR ticket replaced a paper coupon. Without one, the coupon was only ticked as sold.
ALTER TABLE agent_sold_coupons
  ADD COLUMN hold_id CHAR(36) CHARACTER SET ascii COLLATE ascii_bin,
  ADD FOREIGN KEY (hold_id) REFERENCES bookings(hold_id);
