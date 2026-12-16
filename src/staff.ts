import { createHash, randomBytes } from 'node:crypto';
import type { RowDataPacket } from 'mysql2/promise';
import { database } from './db.ts';

type StaffRole = 'ADMIN' | 'SCANNER';
export interface StaffAccount extends RowDataPacket {
  id: number;
  role: StaffRole;
  password_hash: string;
}

const cookieName = 'courtside_staff';
const sessionSeconds = 8 * 60 * 60;
const digest = (value: string) => createHash('sha256').update(value).digest();

export function sameOrigin(request: Request) {
  const origin = process.env.APP_ORIGIN;
  return Boolean(origin && request.headers.get('origin') === new URL(origin).origin);
}

export function sessionCookie(token: string, maxAge = sessionSeconds) {
  const secure = process.env.APP_ORIGIN?.startsWith('https://') ? '; Secure' : '';
  return `${cookieName}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function sessionToken(request: Request) {
  return request.headers.get('cookie')?.match(/(?:^|;\s*)courtside_staff=([a-f0-9]{64})(?:;|$)/)?.[1];
}

export async function allowLoginAttempt(email: string) {
  const key = digest(email);
  const connection = await database().getConnection();
  try {
    await connection.beginTransaction();
    await connection.execute(`
      INSERT INTO staff_login_limits (identity_hash, attempt_count, expires_at)
      VALUES (?, 1, UTC_TIMESTAMP() + INTERVAL 15 MINUTE)
      ON DUPLICATE KEY UPDATE
        attempt_count = IF(expires_at <= UTC_TIMESTAMP(), 1, LEAST(attempt_count + 1, 11)),
        expires_at = IF(expires_at <= UTC_TIMESTAMP(), UTC_TIMESTAMP() + INTERVAL 15 MINUTE, expires_at)
    `, [key]);
    const [[row]] = await connection.execute<(RowDataPacket & { attempt_count: number })[]>(
      'SELECT attempt_count FROM staff_login_limits WHERE identity_hash = ?', [key],
    );
    await connection.commit();
    return row.attempt_count <= 10;
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

export async function createSession(staffId: number) {
  const token = randomBytes(32).toString('hex');
  await database().execute(
    'INSERT INTO staff_sessions VALUES (?, ?, UTC_TIMESTAMP() + INTERVAL 8 HOUR)', [digest(token), staffId],
  );
  return token;
}

export async function getStaff(request: Request) {
  const token = sessionToken(request);
  if (!token) return undefined;
  const [[staff]] = await database().execute<(RowDataPacket & { id: number; role: StaffRole })[]>(`
    SELECT staff.id, staff.role FROM staff_sessions JOIN staff ON staff.id = staff_sessions.staff_id
    WHERE token_hash = ? AND expires_at > UTC_TIMESTAMP() AND staff.active
  `, [digest(token)]);
  return staff;
}

export async function revokeSession(request: Request) {
  const token = sessionToken(request);
  if (token) await database().execute('DELETE FROM staff_sessions WHERE token_hash = ?', [digest(token)]);
}

export async function requireAdmin(request: Request) {
  const staff = await getStaff(request);
  if (!staff) return Response.json({ error: 'Sign in required.' }, { status: 401 });
  if (staff.role !== 'ADMIN') return Response.json({ error: 'Admin access required.' }, { status: 403 });
}
