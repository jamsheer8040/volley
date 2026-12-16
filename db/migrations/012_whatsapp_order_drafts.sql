-- WhatsApp orders are saved again, as drafts that staff confirm once the money arrived.
ALTER TABLE bookings MODIFY channel ENUM('ONLINE', 'OFFICE', 'WHATSAPP') NOT NULL DEFAULT 'ONLINE';
