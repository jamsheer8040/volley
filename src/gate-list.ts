import { randomUUID } from 'node:crypto';
import type { RowDataPacket } from 'mysql2/promise';
import { recordAudit } from './audit.ts';
import { database, inTransaction } from './db.ts';
import { activeGate } from './gate.ts';
import type { Category } from './inventory.ts';
import { csvCell } from './office.ts';
import { passNames, type Pass } from './pass-names.ts';
import { writeSerials } from './serials.ts';

// "enteredAt" is set when the ticket was already used for that day, so a list printed during a match shows who is inside.
export type GateListRow = { serial: number; label: string; name: string; mobile: string; category: Category; type: 'daily' | 'season'; pass: Pass | null; enteredAt: string | null };
export type GateDays = { event: string; today: string; timeZone: string; dates: string[] };
// Every number given with one code. "stopped" are the numbers between them that may not enter on this day.
// The free passes have numbers of their own, so they get their own range.
export type GateRange = { code: string; first: number; last: number; stopped: string; passes?: true };
export type GateList = { rows: GateListRow[]; ranges: GateRange[] };
export type PaperResult = { saved: number[]; already: number[]; refused: { serial: number; reason: string }[] };

export const paperLimit = 500;

export async function gateDays(): Promise<GateDays | null> {
  const gate = await activeGate();
  if (!gate) return null;
  const [rows] = await database().execute<(RowDataPacket & { event: string; date: string })[]>(`
    SELECT t.name AS event, md.local_date AS date FROM match_days AS md JOIN tournaments AS t ON t.id = md.tournament_id
    WHERE t.id = ? AND md.status = 'PUBLISHED' ORDER BY md.local_date
  `, [gate.id]);
  return { event: rows[0]?.event ?? '', today: gate.today, timeZone: gate.timeZone, dates: rows.map(({ date }) => date) };
}

// Everyone who may enter on one day. Blocked and cancelled tickets are left out.
// Only the last four digits of the mobile number, because the list is printed and handed to gate staff.
export async function gateList(staffId: number, date: string): Promise<GateList> {
  const [rows] = await database().execute<(RowDataPacket & GateListRow)[]>(`
    SELECT tickets.serial, CONCAT(tickets.serial_code, tickets.serial) AS label, cg.name, RIGHT(cg.mobile, 4) AS mobile, ch.category, ch.ticket_type AS type, ch.pass,
      (SELECT MAX(a.admitted_at) FROM admissions AS a WHERE a.ticket_id = tickets.id AND a.entry_scope IN (0, md.id)) AS enteredAt
    FROM tickets JOIN bookings AS b ON b.hold_id = tickets.hold_id JOIN checkout_holds AS ch ON ch.id = b.hold_id
    JOIN checkout_guests AS cg ON cg.hold_id = b.hold_id JOIN checkout_hold_days AS chd ON chd.hold_id = b.hold_id
    JOIN match_days AS md ON md.id = chd.match_day_id JOIN tournaments AS t ON t.id = tickets.tournament_id
    WHERE t.active_slot = 1 AND md.local_date = ? AND md.status = 'PUBLISHED' AND b.status = 'PAID' AND tickets.status = 'VALID'
    ORDER BY ch.category, tickets.serial
  `, [date]);
  const [given] = await database().query<(RowDataPacket & { code: string; serial: number; passes: number })[]>(`
    SELECT tickets.serial_code AS code, tickets.serial, ch.pass IS NOT NULL AS passes
    FROM tickets JOIN tournaments AS t ON t.id = tickets.tournament_id JOIN checkout_holds AS ch ON ch.id = tickets.hold_id
    WHERE t.active_slot = 1 ORDER BY code DESC, serial
  `);
  // A COMPLIMENTARY PASS used on an earlier day may not enter again, even when nobody has time to look for the name.
  const allowed = new Set(rows.filter(({ pass, enteredAt }) => pass !== 'VIP' || !enteredAt).map(({ serial }) => serial));
  const ranges = [0, 1].flatMap((passes) => {
    const group = given.filter((ticket) => ticket.passes === passes);
    return [...new Set(group.map(({ code }) => code))].map((code): GateRange => {
      const serials = group.filter((ticket) => ticket.code === code).map(({ serial }) => serial);
      return { code, first: serials[0], last: serials.at(-1)!, stopped: writeSerials(serials.filter((serial) => !allowed.has(serial))), ...(passes && { passes: true }) };
    });
  });
  await inTransaction((connection) => recordAudit(connection, staffId, 'gate_list_opened', { date, rows: rows.length }));
  return { ranges, rows: rows.map((row) => ({ ...row, enteredAt: row.enteredAt && row.enteredAt.replace(' ', 'T') + 'Z' })) };
}

export function gateListCsv({ rows }: Pick<GateList, 'rows'>) {
  const header = ['Number', 'Name', 'Mobile ends with', 'Category', 'Ticket type', 'Entered'];
  const lines = rows.map((row) => [row.label, row.name, row.mobile, row.category, row.pass ? passNames[row.pass] : row.type === 'daily' ? 'Daily' : 'Season', row.enteredAt ? 'YES' : '']);
  return '\ufeff' + [header, ...lines].map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}

// Saves entries that were ticked on paper, so those tickets cannot be used again when scanning is back.
export async function savePaperEntries(staffId: number, date: string, serials: readonly number[]): Promise<PaperResult | { error: string }> {
  const gate = await activeGate();
  if (!gate) return { error: 'There is no active tournament.' };
  if (date > gate.today) return { error: 'This match day has not started yet.' };
  const result: PaperResult = { saved: [], already: [], refused: [] };
  await inTransaction(async (connection) => {
    // One fixed order, so two admins saving lists together cannot block each other.
    for (const serial of [...new Set(serials)].sort((a, b) => a - b)) {
      const refuse = (reason: string) => { result.refused.push({ serial, reason }); };
      // The gate locks the same row, so a scan and a paper entry cannot both count.
      const [[ticket]] = await connection.execute<RowDataPacket[]>(
        'SELECT id, hold_id AS holdId, status FROM tickets WHERE tournament_id = ? AND serial = ? FOR UPDATE', [gate.id, serial],
      );
      if (!ticket) { refuse('No ticket has this number'); continue; }
      const [[booking]] = await connection.execute<RowDataPacket[]>(`
        SELECT b.status, ch.ticket_type AS type, ch.pass, md.id AS dayId FROM bookings AS b JOIN checkout_holds AS ch ON ch.id = b.hold_id
        LEFT JOIN (checkout_hold_days AS chd JOIN match_days AS md ON md.id = chd.match_day_id AND md.local_date = ? AND md.status = 'PUBLISHED') ON chd.hold_id = b.hold_id
        WHERE b.hold_id = ? ORDER BY md.id DESC LIMIT 1
      `, [date, ticket.holdId]);
      if (ticket.status === 'BLOCKED' || booking.status !== 'PAID') { refuse('Blocked or cancelled ticket'); continue; }
      if (!booking.dayId) { refuse('Not a ticket for this day'); continue; }
      const scope = booking.type === 'daily' || booking.pass === 'VIP' ? 0 : booking.dayId;
      const [[used]] = await connection.execute<RowDataPacket[]>('SELECT 1 FROM admissions WHERE ticket_id = ? AND entry_scope = ? FOR SHARE', [ticket.id, scope]);
      if (used) { result.already.push(serial); continue; }
      await connection.execute(`
        INSERT INTO admissions (ticket_id, match_day_id, entry_scope, staff_id, method, request_id, admitted_at)
        VALUES (?, ?, ?, ?, 'PAPER', ?, UTC_TIMESTAMP(3))
      `, [ticket.id, booking.dayId, scope, staffId, randomUUID()]);
      result.saved.push(serial);
    }
    await recordAudit(connection, staffId, 'paper_entries_saved', { date, saved: result.saved.length, already: result.already.length, refused: result.refused.length });
  });
  return result;
}
