import mysql, { type Pool, type PoolConnection, type RowDataPacket } from 'mysql2/promise';

let pool: Pool | undefined;

export function database() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required.');
  return pool ??= mysql.createPool({ uri: url, dateStrings: true, connectionLimit: 10 });
}

export type ActiveTournament = RowDataPacket & { id: number; timeZone: string; mode: 'ONLINE' | 'WHATSAPP'; dailyTickets: number; directSales: number };

export async function inTransaction<T>(run: (connection: PoolConnection) => Promise<T>) {
  const connection = await database().getConnection();
  try {
    await connection.beginTransaction();
    const result = await run(connection);
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

// 'live' is the event on the website. 'real' is the real event, which can be prepared while a test event is live.
// The admin page saves with the id of the event it shows, so a page left open cannot change a different event.
export type EventChoice = 'live' | 'real' | number;
const usable = (event: EventChoice) => event === 'live' ? 'active_slot = 1'
  : event === 'real' ? "id = (SELECT MAX(id) FROM tournaments WHERE kind = 'REAL')" : `id = ${Number(event)} AND (active_slot = 1 OR kind = 'REAL')`;
export const eventId = (event: EventChoice) => `(SELECT id FROM tournaments WHERE ${usable(event)})`;
export function eventFrom(request: Request): EventChoice {
  const event = new URL(request.url).searchParams.get('event') ?? '';
  return event === 'real' ? 'real' : /^\d{1,15}$/.test(event) ? Number(event) : 'live';
}

// Serialize checkout and inventory changes for one event, normally the live one.
export async function withActiveTournamentLock<T>(
  run: (connection: PoolConnection, tournament: ActiveTournament) => Promise<T>,
  event: EventChoice = 'live',
) {
  return await inTransaction(async (connection) => {
    const [[tournament]] = await connection.query<ActiveTournament[]>(`
      SELECT id, time_zone AS timeZone, order_mode AS mode, daily_tickets AS dailyTickets, direct_sales AS directSales FROM tournaments
      WHERE ${usable(event)} FOR UPDATE
    `);
    return tournament ? await run(connection, tournament) : undefined;
  });
}

// Places taken online for one match day and category: paid bookings plus unexpired reservations.
// Free passes have guest seats of their own (passes.ts), so they never take a place that can be sold.
export const claimedQuantity = (dayId: string, category: string) => `(
  SELECT COALESCE(SUM(ch.quantity), 0)
  FROM checkout_hold_days AS hd JOIN checkout_holds AS ch ON ch.id = hd.hold_id
  LEFT JOIN bookings AS b ON b.hold_id = ch.id
  WHERE hd.match_day_id = ${dayId} AND ch.category = ${category} AND ch.pass IS NULL
    AND (ch.expires_at > UTC_TIMESTAMP(3) OR b.status = 'PAID')
)`;
