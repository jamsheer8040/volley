import mysql, { type Pool, type PoolConnection, type RowDataPacket } from 'mysql2/promise';

let pool: Pool | undefined;

export function database() {
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error('DATABASE_URL is required.');
  return pool ??= mysql.createPool({ uri: url, dateStrings: true, connectionLimit: 10 });
}

type ActiveTournament = RowDataPacket & { id: number; timeZone: string };

// Serialize checkout and inventory changes for the active tournament.
export async function withActiveTournamentLock<T>(
  run: (connection: PoolConnection, tournament: ActiveTournament) => Promise<T>,
) {
  const connection = await database().getConnection();
  try {
    await connection.beginTransaction();
    const [[tournament]] = await connection.query<ActiveTournament[]>(`
      SELECT id, time_zone AS timeZone FROM tournaments WHERE active_slot = 1 FOR UPDATE
    `);
    const result = tournament ? await run(connection, tournament) : undefined;
    await connection.commit();
    return result;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}
