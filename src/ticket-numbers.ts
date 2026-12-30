import type { RowDataPacket } from 'mysql2/promise';
import { recordAudit } from './audit.ts';
import { database, eventId, withActiveTournamentLock, type EventChoice } from './db.ts';

// "next" is the number of the next ticket. "given" counts the tickets that already have a code in front.
export type TicketNumbers = { code: string; first: number; last: number | null; next: number; given: number };
type Chosen = { code: string; first: number; last: number };
type Row = RowDataPacket & TicketNumbers;

const select = `SELECT t.serial_code AS code, t.serial_start AS first, t.serial_last AS last, t.next_serial AS next,
  (SELECT COUNT(*) FROM tickets WHERE tickets.tournament_id = t.id AND tickets.serial_code <> '') AS given FROM tournaments AS t WHERE t.id = `;

export async function readTicketNumbers(event: EventChoice): Promise<TicketNumbers | null> {
  const [[row]] = await database().query<Row[]>(select + eventId(event));
  return row ? { ...row } : null;
}

export function parseTicketNumbers(body: Record<string, unknown>): Chosen | { error: string } {
  const code = typeof body.code === 'string' ? body.code.trim().toUpperCase() : '', { first, last } = body;
  // The letter at the end shows where the code stops and the number starts.
  if (!/^[A-Z0-9]{2,11}[A-Z]$/.test(code)) return { error: 'Use 3 to 12 letters and numbers for the code, with a letter at the end.' };
  const ending = (value: unknown): value is number => Number.isInteger(value) && Number(value) >= 100 && Number(value) <= 999;
  if (!ending(first) || !ending(last)) return { error: 'The first and last number must have 3 digits, from 100 to 999.' };
  return last < first ? { error: 'The last number must be bigger than the first.' } : { code, first, last };
}

// A new code or range is used from the next ticket. Tickets that were already given keep their number.
export async function saveTicketNumbers(staffId: number, { code, first, last }: Chosen, event: EventChoice): Promise<{ ok: true } | { error: string }> {
  return await withActiveTournamentLock(async (connection, tournament) => {
    const [[now]] = await connection.query<Row[]>(select + '?', [tournament.id]);
    if (now.given && first !== now.first) return { error: `Tickets were already given from ${now.first}, so the first number cannot change.` };
    if (now.given && last < now.next - 1) return { error: `Number ${now.next - 1} was already given, so the last number cannot be smaller.` };
    await connection.execute('UPDATE tournaments SET serial_code = ?, serial_start = ?, serial_last = ?, next_serial = ? WHERE id = ?', [code, first, last, now.given ? now.next : first, tournament.id]);
    await recordAudit(connection, staffId, 'ticket_numbers_changed', { event: tournament.id, first, last });
    return { ok: true as const };
  }, event) ?? { error: 'This event is no longer open. Refresh the page.' };
}
