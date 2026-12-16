import mysql, { type Pool, type PoolConnection, type RowDataPacket } from 'mysql2/promise';

let pool: Pool | undefined;

export function database() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required.');
  return pool ??= mysql.createPool({ uri: url, dateStrings: true, connectionLimit: 10 });
}

export type ActiveTournament = RowDataPacket & { id: number; timeZone: string; mode: 'ONLINE' | 'WHATSAPP' };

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

// Serialize checkout and inventory changes for the active tournament.
export async function withActiveTournamentLock<T>(
  run: (connection: PoolConnection, tournament: ActiveTournament) => Promise<T>,
) {
  return await inTransaction(async (connection) => {
    const [[tournament]] = await connection.query<ActiveTournament[]>(`
      SELECT id, time_zone AS timeZone, order_mode AS mode FROM tournaments WHERE active_slot = 1 FOR UPDATE
    `);
    return tournament ? await run(connection, tournament) : undefined;
  });
}

// Places taken online for one match day and category: paid bookings plus unexpired reservations.
export const claimedQuantity = (dayId: string, category: string) => `(
  SELECT COALESCE(SUM(ch.quantity), 0)
  FROM checkout_hold_days AS hd JOIN checkout_holds AS ch ON ch.id = hd.hold_id
  LEFT JOIN bookings AS b ON b.hold_id = ch.id
  WHERE hd.match_day_id = ${dayId} AND ch.category = ${category}
    AND (ch.expires_at > UTC_TIMESTAMP(3) OR b.status = 'PAID')
)`;
