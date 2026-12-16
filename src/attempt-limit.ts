import { createHash } from 'node:crypto';
import type { RowDataPacket } from 'mysql2/promise';
import { database } from './db.ts';

// Count attempts per key in a 15 minute window that starts at the first attempt.
export async function allowAttempt(key: string, limit: number) {
  const hash = createHash('sha256').update(key).digest();
  const connection = await database().getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(`
      INSERT INTO attempt_limits (identity_hash, attempt_count, expires_at)
      VALUES (?, 1, UTC_TIMESTAMP() + INTERVAL 15 MINUTE)
      ON DUPLICATE KEY UPDATE
        attempt_count = IF(expires_at <= UTC_TIMESTAMP(), 1, LEAST(attempt_count + 1, 10000)),
        expires_at = IF(expires_at <= UTC_TIMESTAMP(), UTC_TIMESTAMP() + INTERVAL 15 MINUTE, expires_at)
    `, [hash]);
    const [[row]] = await connection.execute<(RowDataPacket & { attempt_count: number })[]>(
      'SELECT attempt_count FROM attempt_limits WHERE identity_hash = ?', [hash],
    );
    await connection.commit();
    return row.attempt_count <= limit;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function attemptsUsed(key: string) {
  const [[row]] = await database().execute<(RowDataPacket & { attempts: number })[]>(
    'SELECT attempt_count AS attempts FROM attempt_limits WHERE identity_hash = ? AND expires_at > UTC_TIMESTAMP()',
    [createHash('sha256').update(key).digest()],
  );
  return row?.attempts ?? 0;
}
