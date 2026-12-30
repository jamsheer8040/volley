-- A ticket number is a secret code and a 3-digit ending. A ticket keeps the code it was given, so earlier tickets keep their number.
ALTER TABLE tournaments ADD COLUMN serial_code VARCHAR(12) NOT NULL DEFAULT '', ADD COLUMN serial_last INT UNSIGNED;
ALTER TABLE tickets ADD COLUMN serial_code VARCHAR(12) NOT NULL DEFAULT '';
UPDATE tournaments SET serial_code = '76845F76T', serial_start = 136, next_serial = 136, serial_last = 987 WHERE kind = 'REAL';
