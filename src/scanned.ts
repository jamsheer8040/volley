import type { RowDataPacket } from 'mysql2/promise';
import { recordAudit } from './audit.ts';
import { database, inTransaction } from './db.ts';
import type { GateDays } from './gate-list.ts';
import { ticketCategories, type Category } from './inventory.ts';
import { csvCell } from './office.ts';
import { passNames, type Pass } from './pass-names.ts';

// One person who was let in. The time of a PAPER entry is when an admin saved it, not when the person came.
export type Entry = { label: string; reference: string; name: string; gate: Category; ticket: string; at: string; staff: string; method: 'QR' | 'CODE' | 'PAPER' };
// "tickets" are the ones that came in on this day or still can.
export type GateCount = { gate: Category; entered: number; tickets: number };
export type Scanned = { days: GateDays; date: string; counts: GateCount[]; entries: Entry[] };

type Row = RowDataPacket & Pick<Entry, 'label' | 'reference' | 'name' | 'gate'> & { type: 'daily' | 'season'; pass: Pass | null }
  & ({ at: string; staff: string; method: Entry['method'] } | { at: null; staff: null; method: null });

// Everyone who was let in on one match day, the latest first. It only reads, so it never holds up a scan.
export async function scannedTickets(days: GateDays, date: string): Promise<Scanned> {
  // These are the same entries that the scanner page counts. An entry without a scope stopped counting when its match day was moved.
  const [rows] = await database().execute<Row[]>(`
    SELECT CONCAT(tickets.serial_code, tickets.serial) AS label, b.reference, cg.name, ch.category AS gate, ch.ticket_type AS type, ch.pass,
      a.admitted_at AS at, staff.email AS staff, a.method
    FROM tickets JOIN bookings AS b ON b.hold_id = tickets.hold_id JOIN checkout_holds AS ch ON ch.id = b.hold_id
    JOIN checkout_guests AS cg ON cg.hold_id = b.hold_id JOIN checkout_hold_days AS chd ON chd.hold_id = b.hold_id
    JOIN match_days AS md ON md.id = chd.match_day_id JOIN tournaments AS t ON t.id = tickets.tournament_id
    LEFT JOIN (admissions AS a JOIN staff ON staff.id = a.staff_id) ON a.ticket_id = tickets.id AND a.match_day_id = md.id AND a.entry_scope IS NOT NULL
    WHERE t.active_slot = 1 AND md.local_date = ? AND md.status = 'PUBLISHED' AND (a.id IS NOT NULL OR (b.status = 'PAID' AND tickets.status = 'VALID'
      AND NOT EXISTS (SELECT 1 FROM admissions AS used WHERE used.ticket_id = tickets.id AND used.entry_scope = 0)))
    ORDER BY a.admitted_at DESC, tickets.serial
  `, [date]);
  const entries = rows.flatMap(({ label, reference, name, gate, type, pass, at, staff, method }): Entry[] => at === null ? []
    : [{ label, reference, name, gate, ticket: pass ? passNames[pass] : type === 'daily' ? 'Daily' : 'Season', at: at.replace(' ', 'T') + 'Z', staff, method }]);
  const counts = ticketCategories.map((gate) => ({ gate, entered: entries.filter((entry) => entry.gate === gate).length, tickets: rows.filter((row) => row.gate === gate).length }))
    // The ground has a Gallery gate and a Chair gate. VIP is shown only when such tickets were sold.
    .filter(({ gate, tickets }) => gate !== 'VIP' || tickets > 0);
  return { days, date, counts, entries };
}

export async function scannedCsv(staffId: number, { days, date, entries }: Scanned) {
  await inTransaction((connection) => recordAudit(connection, staffId, 'scanned_list_downloaded', { date, rows: entries.length }));
  const how = { QR: 'QR code', CODE: 'Typed code', PAPER: 'Paper list' };
  const header = ['Ticket number', 'Name', 'Gate', 'Ticket type', 'Time', 'How', 'Scanned by'];
  const lines = entries.map((entry) => [entry.label, entry.name, entry.gate, entry.ticket,
    new Date(entry.at).toLocaleString('sv-SE', { timeZone: days.timeZone, dateStyle: 'short', timeStyle: 'short' }), how[entry.method], entry.staff]);
  // The first character tells Excel the file is UTF-8, so Malayalam names open correctly.
  return '\ufeff' + [header, ...lines].map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
