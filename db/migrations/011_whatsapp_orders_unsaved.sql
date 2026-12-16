-- WhatsApp orders are no longer saved. Staff create the booking when they issue the tickets.
UPDATE checkout_holds JOIN bookings ON bookings.hold_id = checkout_holds.id
  SET checkout_holds.expires_at = UTC_TIMESTAMP(3), bookings.status = 'CANCELLED'
  WHERE bookings.channel = 'WHATSAPP' AND bookings.status = 'PENDING_PAYMENT';
UPDATE bookings SET channel = 'OFFICE' WHERE channel = 'WHATSAPP';
ALTER TABLE bookings MODIFY channel ENUM('ONLINE', 'OFFICE') NOT NULL DEFAULT 'ONLINE';
