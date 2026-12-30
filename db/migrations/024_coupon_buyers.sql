-- The person who bought a paper coupon, saved before the QR ticket is issued. After that, the booking holds the name and number.
ALTER TABLE agent_sold_coupons
  ADD COLUMN buyer_name VARCHAR(120),
  ADD COLUMN buyer_mobile VARCHAR(16);
