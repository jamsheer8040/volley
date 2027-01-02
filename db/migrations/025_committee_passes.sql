-- Free passes that the committee gives out itself. Every other ticket keeps NULL here.
-- ELITE lets its guest in at the Chair gate once on each match day. VIP is shown as COMPLIMENTARY PASS. It is for one gate, Gallery or Chair, and lets its guest in once in the whole event.
ALTER TABLE checkout_holds ADD COLUMN pass ENUM('ELITE', 'VIP'),
  ADD CONSTRAINT holds_pass CHECK (pass IS NULL OR (ticket_type = 'season' AND (category = 'Chair' OR (pass = 'VIP' AND category = 'Gallery'))));
-- Only staff can give something for free, so the website still always has a price.
ALTER TABLE bookings DROP CHECK bookings_chk_1, ADD CONSTRAINT bookings_priced CHECK (amount_paise > 0 OR channel = 'OFFICE');
-- Guests have seats of their own, on top of the seats that are sold.
ALTER TABLE tournaments ADD COLUMN guest_gallery INT UNSIGNED NOT NULL DEFAULT 50, ADD COLUMN guest_chair INT UNSIGNED NOT NULL DEFAULT 50;
