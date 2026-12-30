import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { recordAudit } from './audit.ts';
import { database, eventId, inTransaction, type EventChoice } from './db.ts';
import { localDate } from './schedule.ts';

export type EventKind = 'REAL' | 'TEST' | 'ARCHIVED';
export type EventInfo = { id: number; name: string; venue: string; timeZone: string; startDate: string; endDate: string; kind: EventKind };
type EventRow = RowDataPacket & EventInfo & { active: number };
type Result = { status: number; error?: string; name?: string };

// The first ticket number of each test event. A new one takes the next in line, so its tickets are not mixed up with the last test.
const testSerials = [1351, 3231, 5471, 6121];

const columns = 'id, name, venue, time_zone AS timeZone, start_date AS startDate, end_date AS endDate, kind';

export async function readEvent(event: EventChoice): Promise<EventInfo | null> {
  const [[row]] = await database().query<EventRow[]>(`SELECT ${columns} FROM tournaments WHERE id = ${eventId(event)}`);
  return row ? { ...row } : null;
}

// Every event is locked, so nobody can buy or issue a ticket while the website changes from one to another.
async function switching(run: (connection: PoolConnection, live: EventRow | undefined, real: EventRow | undefined) => Promise<Result>): Promise<Result> {
  return await inTransaction(async (connection) => {
    const [events] = await connection.query<EventRow[]>(`SELECT ${columns}, active FROM tournaments ORDER BY id FOR UPDATE`);
    return await run(connection, events.find(({ active }) => active), events.filter(({ kind }) => kind === 'REAL').at(-1));
  });
}

async function makeLive(connection: PoolConnection, id: number) {
  await connection.query('UPDATE tournaments SET active = FALSE WHERE active');
  await connection.execute('UPDATE tournaments SET active = TRUE WHERE id = ?', [id]);
}

// Takes the test event off the website and puts the real one on it. Its bookings stay saved, but its tickets stop working.
export const disableTestEvent = (staffId?: number) => switching(async (connection, live, real) => {
  if (!real) return { status: 409, error: 'There is no real event to show. Create it first.' };
  if (live?.kind !== 'TEST') return { status: 409, error: 'The test event is already disabled.' };
  // A payment that arrives after the change could not be matched to a ticket.
  const [[{ paying }]] = await connection.execute<(RowDataPacket & { paying: number })[]>(`
    SELECT COUNT(*) AS paying FROM bookings AS b JOIN checkout_holds AS ch ON ch.id = b.hold_id
    WHERE ch.tournament_id = ? AND b.status = 'PENDING_PAYMENT' AND b.gateway_order_id IS NOT NULL AND ch.expires_at > UTC_TIMESTAMP(3)
  `, [live.id]);
  if (paying) return { status: 409, error: 'Someone is paying online for a test ticket right now. Try again in 10 minutes.' };
  await makeLive(connection, real.id);
  if (staffId) await recordAudit(connection, staffId, 'test_event_disabled', { test: live.id, live: real.id });
  return { status: 200, name: real.name };
});

// Starts a test event for today and tomorrow with the real event's prices and payment settings.
export const startTestEvent = (staffId?: number) => switching(async (connection, live, real) => {
  if (!real) return { status: 409, error: 'Create the real event first.' };
  const today = localDate(new Date(), real.timeZone);
  if (live?.kind === 'TEST' && live.startDate === today) return { status: 409, error: 'A test event for today is already on.' };
  const [[{ sold }]] = await connection.execute<(RowDataPacket & { sold: number })[]>(`
    SELECT COUNT(*) AS sold FROM bookings AS b JOIN checkout_holds AS ch ON ch.id = b.hold_id
    WHERE ch.tournament_id = ? AND (b.status IN ('PAID', 'PAYMENT_EXCEPTION') OR (b.status = 'PENDING_PAYMENT' AND ch.expires_at > UTC_TIMESTAMP(3)))
  `, [real.id]);
  if (sold) return { status: 409, error: `${real.name} already has bookings, so it cannot be taken off the website for a test.` };
  // Two days, so a ticket for the wrong day and a season pass can be tested too.
  const tomorrow = new Date(Date.parse(today) + 86_400_000).toISOString().slice(0, 10);
  const [[last]] = await connection.query<(RowDataPacket & { start: number })[]>("SELECT serial_start AS start FROM tournaments WHERE kind = 'TEST' ORDER BY id DESC LIMIT 1");
  const serial = testSerials[(testSerials.indexOf(last?.start) + 1) % testSerials.length];
  const [{ insertId }] = await connection.execute<ResultSetHeader>(`
    INSERT INTO tournaments (name, venue, time_zone, start_date, end_date, order_mode, whatsapp_number, upi_id, upi_name, serial_start, next_serial, daily_tickets, direct_sales, kind, active)
    SELECT 'TEST EVENT', venue, time_zone, ?, ?, order_mode, whatsapp_number, upi_id, upi_name, ?, ?, daily_tickets, direct_sales, 'TEST', FALSE FROM tournaments WHERE id = ?
  `, [today, tomorrow, serial, serial, real.id]);
  for (const date of [today, tomorrow]) {
    // No gate times, so testing works at any hour.
    const [day] = await connection.execute<ResultSetHeader>("INSERT INTO match_days (tournament_id, local_date, status) VALUES (?, ?, 'PUBLISHED')", [insertId, date]);
    await connection.execute(`
      INSERT INTO match_day_inventory (match_day_id, category, capacity, printed_reserved, daily_price_paise, daily_sales_open)
      SELECT ?, category, 50, 0, daily_price_paise, daily_price_paise IS NOT NULL FROM match_day_inventory
      WHERE match_day_id = (SELECT id FROM match_days WHERE tournament_id = ? AND status <> 'CANCELLED' ORDER BY local_date LIMIT 1)
    `, [day.insertId, real.id]);
  }
  await connection.execute(`
    INSERT INTO season_products (tournament_id, category, price_paise, sales_open) SELECT ?, category, price_paise, TRUE FROM season_products WHERE tournament_id = ?
  `, [insertId, real.id]);
  await makeLive(connection, insertId);
  if (staffId) await recordAudit(connection, staffId, 'test_event_started', { test: insertId });
  return { status: 200, name: `TEST EVENT (${today} and ${tomorrow})` };
});
