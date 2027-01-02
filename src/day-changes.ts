import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { recordAudit } from './audit.ts';
import { claimedQuantity, database, eventId, withActiveTournamentLock, type ActiveTournament, type EventChoice } from './db.ts';
import type { Category } from './inventory.ts';
import { eligibleSeasonDates, isCalendarDate, isClockTime, localDate, type AdmissionDay } from './schedule.ts';

export type DayCustomer = {
  reference: string; name: string; mobile: string; type: 'daily' | 'season'; category: Category; quantity: number;
  paid: boolean; date: string; told: boolean;
};
type Day = RowDataPacket & AdmissionDay & { id: number; gateOpen: string | null; gateClose: string | null };
type Result = { status: number; error?: string; date?: string; moved?: number };
export type NewSchedule = { date: string; gateOpen: string | null; gateClose: string | null };

// Returns undefined for anything that is not a usable time, and null for no time.
export function clock(value: unknown) {
  if (value === null || value === undefined || value === '') return null;
  return isClockTime(value) ? (value.length === 5 ? value + ':00' : value) : undefined;
}

// A booking still matters for a day when it has a ticket that was not used for it, or is an open WhatsApp draft.
// Takes the day id, because a season pass is used separately for each day.
const open = `(
  (b.status = 'PAID' AND EXISTS (SELECT 1 FROM tickets AS t WHERE t.hold_id = ch.id AND NOT EXISTS (
    SELECT 1 FROM admissions AS a WHERE a.ticket_id = t.id AND a.entry_scope IN (0, ?))))
  OR (b.status = 'PENDING_PAYMENT' AND b.channel = 'WHATSAPP' AND ch.expires_at > UTC_TIMESTAMP(3))
)`;

async function findDay(connection: PoolConnection, tournamentId: number, date: string) {
  const [[day]] = await connection.execute<Day[]>(`
    SELECT id, local_date AS date, gate_open AS gateOpen, gate_close AS gateClose, status
    FROM match_days WHERE tournament_id = ? AND local_date = ?
  `, [tournamentId, date]);
  return day;
}

// Someone paying right now agreed to the old date, so the change waits until they finish.
async function payingNow(connection: PoolConnection, dayId: number): Promise<Result | undefined> {
  const [[{ count }]] = await connection.execute<(RowDataPacket & { count: number })[]>(`
    SELECT COUNT(*) AS count FROM checkout_hold_days AS chd JOIN checkout_holds AS ch ON ch.id = chd.hold_id JOIN bookings AS b ON b.hold_id = ch.id
    WHERE chd.match_day_id = ? AND b.status = 'PENDING_PAYMENT' AND b.channel = 'ONLINE' AND ch.expires_at > UTC_TIMESTAMP(3)
  `, [dayId]);
  if (!count) return undefined;
  return { status: 409, error: `${count} ${count === 1 ? 'customer is' : 'customers are'} paying for this day right now. Try again in 10 minutes. To stop new bookings, turn off online sales for this day first.` };
}

const locked = async (event: EventChoice, run: (connection: PoolConnection, tournament: ActiveTournament) => Promise<Result>): Promise<Result> =>
  await withActiveTournamentLock(async (connection, tournament) => {
    const result = await run(connection, tournament);
    // A refused change must leave nothing behind.
    if (result.status !== 200) await connection.query('ROLLBACK');
    return result;
  }, event) ?? { status: 409, error: 'This event is no longer open. Refresh the page.' };

// Rain stopped play after people entered, so their entries no longer use up the tickets. The history keeps them.
async function releaseEntries(connection: PoolConnection, dayId: number) {
  const [result] = await connection.execute<ResultSetHeader>('UPDATE admissions SET entry_scope = NULL WHERE match_day_id = ? AND entry_scope IS NOT NULL', [dayId]);
  return result.affectedRows;
}

// The match day keeps its id, so every ticket, pass and entry already linked to it follows to the new date.
export const moveDay = (staffId: number, from: string, next: NewSchedule, note: string, reentry: boolean, event: EventChoice = 'live') => locked(event, async (connection, tournament) => {
  const day = await findDay(connection, tournament.id, from);
  if (!day) return { status: 404, error: 'Match day not found.' };
  if (day.status === 'CANCELLED') return { status: 409, error: 'This match day was cancelled.' };
  const newDate = next.date !== from;
  if (!newDate && next.gateOpen === day.gateOpen && next.gateClose === day.gateClose) return { status: 400, error: 'Choose a new date or new gate times.' };
  if (newDate && next.date < localDate(new Date(), tournament.timeZone)) return { status: 400, error: 'Choose today or a later date.' };
  const taken = newDate && await findDay(connection, tournament.id, next.date);
  if (taken) {
    return { status: 409, error: taken.status === 'CANCELLED' ? 'A cancelled match day is already on that date. Choose another date.'
      : 'There is already a match day on that date. To combine the two, cancel this day and move its tickets there.' };
  }
  const wait = await payingNow(connection, day.id);
  if (wait) return wait;
  await connection.execute(`
    UPDATE match_days SET local_date = ?, gate_open = ?, gate_close = ?, schedule_note = ?, previous_date = ? WHERE id = ?
  `, [next.date, next.gateOpen, next.gateClose, note, newDate ? from : null, day.id]);
  await connection.execute('UPDATE tournaments SET start_date = LEAST(start_date, ?), end_date = GREATEST(end_date, ?) WHERE id = ?', [next.date, next.date, tournament.id]);
  // Everyone on this day needs to hear about the new change, also those told about an earlier one.
  await connection.execute('UPDATE checkout_hold_days SET moved_from = NULL, notified_at = NULL WHERE match_day_id = ?', [day.id]);
  // New gate times on the same date are still the same visit.
  const released = reentry && newDate ? await releaseEntries(connection, day.id) : 0;
  await recordAudit(connection, staffId, 'match_day_moved', { day: day.id, from, to: next.date, released, gateOpen: next.gateOpen, gateClose: next.gateClose, reason: note });
  return { status: 200, date: next.date };
});

// Closes a day. Unused daily tickets go to another match day with the same codes. Season passes keep their other days.
export const cancelDay = (staffId: number, from: string, replacement: string | null, note: string, reentry: boolean, event: EventChoice = 'live') => locked(event, async (connection, tournament) => {
  const day = await findDay(connection, tournament.id, from);
  if (!day) return { status: 404, error: 'Match day not found.' };
  if (day.status === 'CANCELLED') return { status: 409, error: 'This match day was already cancelled.' };
  const wait = await payingNow(connection, day.id);
  if (wait) return wait;

  const released = reentry ? await releaseEntries(connection, day.id) : 0;
  // A pass that has no other match day left would be worthless, so it moves like a daily ticket.
  const [moving] = await connection.execute<(RowDataPacket & { id: string; category: Category; quantity: number; pass: string | null })[]>(`
    SELECT ch.id, ch.category, ch.quantity, ch.pass FROM checkout_hold_days AS chd
    JOIN checkout_holds AS ch ON ch.id = chd.hold_id JOIN bookings AS b ON b.hold_id = ch.id
    WHERE chd.match_day_id = ? AND ${open} AND (ch.ticket_type = 'daily' OR NOT EXISTS (
      SELECT 1 FROM checkout_hold_days AS other JOIN match_days AS md ON md.id = other.match_day_id
      WHERE other.hold_id = ch.id AND other.match_day_id <> chd.match_day_id AND md.status = 'PUBLISHED' AND md.local_date >= ?))
  `, [day.id, day.id, localDate(new Date(), tournament.timeZone)]);
  const [inventory] = await connection.execute<(RowDataPacket & { category: Category; printed: number })[]>(
    'SELECT category, printed_reserved AS printed FROM match_day_inventory WHERE match_day_id = ?', [day.id],
  );
  const printed = inventory.reduce((sum, row) => sum + row.printed, 0);
  if (!replacement && (moving.length || printed)) return { status: 400, error: 'Tickets were sold or printed for this day. Choose the match day they move to.' };

  if (replacement) {
    const target = await findDay(connection, tournament.id, replacement);
    if (!target || target.id === day.id || !eligibleSeasonDates([target], new Date(), tournament.timeZone).length) {
      return { status: 400, error: 'Choose a published match day that has not ended.' };
    }
    const [places] = await connection.execute<(RowDataPacket & { category: Category; free: number })[]>(`
      SELECT category, CAST(capacity AS SIGNED) - CAST(printed_reserved AS SIGNED) - CAST(${claimedQuantity('i.match_day_id', 'i.category')} AS SIGNED) AS free
      FROM match_day_inventory AS i WHERE match_day_id = ?
    `, [target.id]);
    const short = inventory.flatMap(({ category, printed }) => {
      const needed = printed + moving.reduce((sum, row) => sum + (row.category === category && !row.pass ? row.quantity : 0), 0);
      const missing = needed - Number(places.find((row) => row.category === category)?.free ?? 0);
      return needed && missing > 0 ? [`${missing} more ${category}`] : [];
    });
    if (short.length) return { status: 409, error: `The new day needs ${short.join(', ')} places. Raise its capacity in Daily ticket inventory first, if the venue has room.` };
    for (const { category, printed } of inventory) {
      if (printed) await connection.execute('UPDATE match_day_inventory SET printed_reserved = printed_reserved + ? WHERE match_day_id = ? AND category = ?', [printed, target.id, category]);
    }
    if (moving.length) {
      await connection.query('UPDATE checkout_hold_days SET match_day_id = ?, moved_from = ?, notified_at = NULL WHERE match_day_id = ? AND hold_id IN (?)',
        [target.id, day.id, day.id, moving.map(({ id }) => id)]);
    }
  }
  await connection.execute('UPDATE checkout_hold_days SET notified_at = NULL WHERE match_day_id = ?', [day.id]);
  await connection.execute("UPDATE match_days SET status = 'CANCELLED', schedule_note = ? WHERE id = ?", [note, day.id]);
  await recordAudit(connection, staffId, 'match_day_cancelled', { day: day.id, from, to: replacement, bookings: moving.length, printed, released, reason: note });
  return { status: 200, moved: moving.reduce((sum, { quantity }) => sum + quantity, 0) };
});

// Who holds an unused ticket for a day. After a change, these are the customers to tell.
export async function dayCustomers(date: string, event: EventChoice = 'live'): Promise<DayCustomer[] | null> {
  const [[day]] = await database().execute<(RowDataPacket & { id: number; status: string })[]>(
    `SELECT id, status FROM match_days WHERE tournament_id = ${eventId(event)} AND local_date = ?`, [date],
  );
  if (!day) return null;
  const [rows] = await database().execute<(RowDataPacket & DayCustomer)[]>(`
    SELECT b.reference, cg.name, cg.mobile, ch.ticket_type AS type, ch.category, ch.quantity, b.status = 'PAID' AS paid,
      md.local_date AS date, chd.notified_at IS NOT NULL AS told
    FROM checkout_hold_days AS chd JOIN match_days AS md ON md.id = chd.match_day_id JOIN checkout_holds AS ch ON ch.id = chd.hold_id
    JOIN bookings AS b ON b.hold_id = ch.id JOIN checkout_guests AS cg ON cg.hold_id = ch.id
    WHERE (chd.moved_from = ? OR (chd.match_day_id = ? AND (ch.ticket_type = 'season' OR ?))) AND ${open}
    ORDER BY cg.name, b.reference
  `, [day.id, day.id, day.status !== 'CANCELLED', day.id]);
  return rows.map((row) => ({ ...row, paid: Boolean(row.paid), told: Boolean(row.told) }));
}

// Staff opened the message for this customer. WhatsApp cannot tell us whether it was sent.
export async function markTold(date: string, reference: string, event: EventChoice = 'live') {
  const [result] = await database().execute<ResultSetHeader>(`
    UPDATE checkout_hold_days AS chd JOIN bookings AS b ON b.hold_id = chd.hold_id
    JOIN match_days AS md ON md.id = chd.match_day_id OR md.id = chd.moved_from
    SET chd.notified_at = UTC_TIMESTAMP(3) WHERE md.tournament_id = ${eventId(event)} AND md.local_date = ? AND b.reference = ?
  `, [date, reference]);
  return result.affectedRows > 0;
}

export function parseSchedule(body: Record<string, unknown>): NewSchedule | undefined {
  const gateOpen = clock(body.gateOpen), gateClose = clock(body.gateClose);
  if (!isCalendarDate(body.newDate) || gateOpen === undefined || gateClose === undefined || (gateOpen && gateClose && gateOpen >= gateClose)) return undefined;
  return { date: body.newDate, gateOpen, gateClose };
}
