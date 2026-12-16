-- REAL is the event being sold or prepared, TEST is for practice, ARCHIVED is kept for reference only.
ALTER TABLE tournaments ADD COLUMN kind ENUM('REAL', 'TEST', 'ARCHIVED') NOT NULL DEFAULT 'REAL';
UPDATE tournaments SET kind = 'TEST' WHERE name = 'TEST EVENT - today';
