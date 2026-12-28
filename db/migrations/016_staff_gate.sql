-- The ticket types a gate scanner account may let in. NULL means the phone chooses.
ALTER TABLE staff ADD COLUMN gate SET('Gallery', 'Chair', 'VIP');
