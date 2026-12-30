-- Tickets of the real event that were given before the secret code get the first numbers with the code, in the same order. QR codes do not change.
UPDATE tickets JOIN (
  SELECT old.id, t.serial_code AS code, t.next_serial - 1 + ROW_NUMBER() OVER (PARTITION BY old.tournament_id ORDER BY old.serial) AS number
  FROM tickets AS old JOIN tournaments AS t ON t.id = old.tournament_id
  WHERE t.kind = 'REAL' AND t.serial_code <> '' AND old.serial_code = ''
) AS numbered ON numbered.id = tickets.id
SET tickets.serial_code = numbered.code, tickets.serial = numbered.number;
UPDATE tournaments JOIN (SELECT tournament_id, MAX(serial) AS last FROM tickets WHERE serial_code <> '' GROUP BY tournament_id) AS given ON given.tournament_id = tournaments.id
SET next_serial = GREATEST(next_serial, given.last + 1) WHERE kind = 'REAL';
