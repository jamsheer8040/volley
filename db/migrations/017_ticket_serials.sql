-- Short numbers printed on the tickets, so staff can check them on a paper list when the scanner is down.
-- The real event counts from 8041. Each test event uses another start, see src/events.ts.
ALTER TABLE tournaments
  ADD COLUMN serial_start INT UNSIGNED NOT NULL DEFAULT 8041,
  ADD COLUMN next_serial INT UNSIGNED NOT NULL DEFAULT 8041;
UPDATE tournaments SET serial_start = 1351 WHERE kind = 'TEST';

ALTER TABLE tickets ADD COLUMN tournament_id BIGINT UNSIGNED, ADD COLUMN serial INT UNSIGNED;
UPDATE tickets JOIN (
  SELECT old.id, ch.tournament_id AS event,
    t.serial_start - 1 + ROW_NUMBER() OVER (PARTITION BY ch.tournament_id ORDER BY old.issued_at, old.hold_id, old.sequence) AS number
  FROM tickets AS old JOIN checkout_holds AS ch ON ch.id = old.hold_id JOIN tournaments AS t ON t.id = ch.tournament_id
) AS numbered ON numbered.id = tickets.id
SET tickets.tournament_id = numbered.event, tickets.serial = numbered.number;
UPDATE tournaments SET next_serial = serial_start + (SELECT COUNT(*) FROM tickets WHERE tickets.tournament_id = tournaments.id);
ALTER TABLE tickets
  MODIFY tournament_id BIGINT UNSIGNED NOT NULL, MODIFY serial INT UNSIGNED NOT NULL,
  ADD UNIQUE (tournament_id, serial), ADD FOREIGN KEY (tournament_id) REFERENCES tournaments(id);

-- PAPER is an entry ticked on the printed gate list and saved here afterwards.
ALTER TABLE admissions MODIFY method ENUM('QR', 'CODE', 'PAPER') NOT NULL;
