import { randomInt } from 'node:crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { recordAudit } from './audit.ts';
import { readableAlphabet } from './booking-keys.ts';
import { database, inTransaction } from './db.ts';
import { hashPassword } from './password.ts';
import type { StaffRole } from './staff.ts';

export type StaffMember = { id: number; email: string; role: StaffRole; active: boolean };
type Result = { status: number; error?: string; email?: string; password?: string };

// 16 characters in groups of four, easy to read out. Only its hash is stored, so it is shown once.
const newPassword = () => Array.from({ length: 4 }, () =>
  Array.from({ length: 4 }, () => readableAlphabet[randomInt(readableAlphabet.length)]).join('')).join('-');

export async function listStaff(): Promise<StaffMember[]> {
  const [rows] = await database().query<(RowDataPacket & StaffMember)[]>('SELECT id, email, role, active FROM staff ORDER BY role, email');
  return rows.map((row) => ({ ...row, active: Boolean(row.active) }));
}

export async function createStaff(adminId: number, value: unknown, role: unknown): Promise<Result> {
  if (role !== 'SCANNER' && role !== 'ISSUER') return { status: 400, error: 'Choose what this account is for.' };
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { status: 400, error: 'Enter a valid email address.' };
  const password = newPassword();
  const hash = await hashPassword(password);
  try {
    await inTransaction(async (connection) => {
      const [{ insertId }] = await connection.execute<ResultSetHeader>('INSERT INTO staff (email, password_hash, role) VALUES (?, ?, ?)', [email, hash, role]);
      await recordAudit(connection, adminId, 'staff_created', { staffId: insertId, role });
    });
  } catch (error) {
    if ((error as { code?: string }).code === 'ER_DUP_ENTRY') return { status: 409, error: 'An account with this email already exists.' };
    throw error;
  }
  return { status: 201, email, password };
}

// Admin accounts cannot be changed here, so an admin cannot lock the office out by mistake.
export async function updateStaff(adminId: number, id: unknown, change: unknown): Promise<Result> {
  if (!Number.isInteger(id) || !['on', 'off', 'password'].includes(change as string)) return { status: 400, error: 'Choose an account and a change.' };
  const password = change === 'password' ? newPassword() : undefined;
  const hash = password && await hashPassword(password);
  return await inTransaction(async (connection) => {
    const [[staff]] = await connection.execute<RowDataPacket[]>("SELECT email FROM staff WHERE id = ? AND role <> 'ADMIN' FOR UPDATE", [id as number]);
    if (!staff) return { status: 404, error: 'Account not found.' };
    if (hash) await connection.execute('UPDATE staff SET password_hash = ? WHERE id = ?', [hash, id as number]);
    else await connection.execute('UPDATE staff SET active = ? WHERE id = ?', [change === 'on', id as number]);
    // Signs out every phone using this account straight away.
    if (change !== 'on') await connection.execute('DELETE FROM staff_sessions WHERE staff_id = ?', [id as number]);
    await recordAudit(connection, adminId, { on: 'staff_enabled', off: 'staff_disabled', password: 'staff_password_changed' }[change as 'on'], { staffId: id });
    return { status: 200, email: staff.email, password };
  });
}
