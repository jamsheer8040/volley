import { randomInt } from 'node:crypto';
import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { recordAudit } from './audit.ts';
import { readableAlphabet } from './booking-keys.ts';
import { database, inTransaction } from './db.ts';
import { isCategory, ticketCategories, type Category } from './inventory.ts';
import { hashPassword } from './password.ts';
import { isAdmin, readGate, type StaffRole } from './staff.ts';

export type StaffMember = { id: number; email: string; role: StaffRole; active: boolean; gate: Category[] | null };
type Result = { status: number; error?: string; email?: string; password?: string };

// 16 characters in groups of four, easy to read out. Only its hash is stored, so it is shown once.
const newPassword = () => Array.from({ length: 4 }, () =>
  Array.from({ length: 4 }, () => readableAlphabet[randomInt(readableAlphabet.length)]).join('')).join('-');

export async function listStaff(): Promise<StaffMember[]> {
  const [rows] = await database().query<(RowDataPacket & Omit<StaffMember, 'gate'> & { gate: string | null })[]>('SELECT id, email, role, active, gate FROM staff ORDER BY role, email');
  return rows.map((row) => ({ ...row, active: Boolean(row.active), gate: readGate(row.gate) }));
}

// No ticket types means the phone chooses, which is stored as NULL.
function parseGate(value: unknown) {
  if (!Array.isArray(value) || !value.every(isCategory)) return undefined;
  return { saved: ticketCategories.filter((category) => value.includes(category)).join(',') || null };
}

// Admins manage scanner and issuer accounts. Only the super admin manages admins, and nobody
// manages the super admin here, so the office can never lock itself out.
const canManage = (actor: StaffRole | undefined, target: StaffRole) =>
  target === 'ADMIN' ? actor === 'SUPER_ADMIN' : target !== 'SUPER_ADMIN' && isAdmin(actor);
const refused: Result = { status: 403, error: 'Only the super admin can manage admin accounts.' };

export async function createStaff(adminId: number, value: unknown, role: unknown, gateTypes: unknown = []): Promise<Result> {
  if (role !== 'SCANNER' && role !== 'ISSUER' && role !== 'ADMIN') return { status: 400, error: 'Choose what this account is for.' };
  const gate = parseGate(gateTypes);
  if (!gate || (gate.saved && role !== 'SCANNER')) return { status: 400, error: 'Choose the gate again.' };
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) return { status: 400, error: 'Enter a valid email address.' };
  const password = newPassword();
  const hash = await hashPassword(password);
  try {
    const allowed = await inTransaction(async (connection) => {
      const [[actor]] = await connection.execute<RowDataPacket[]>('SELECT role FROM staff WHERE id = ? AND active FOR SHARE', [adminId]);
      if (!canManage(actor?.role, role)) return false;
      const [{ insertId }] = await connection.execute<ResultSetHeader>('INSERT INTO staff (email, password_hash, role, gate) VALUES (?, ?, ?, ?)', [email, hash, role, gate.saved]);
      await recordAudit(connection, adminId, 'staff_created', { staffId: insertId, role, gate: gate.saved });
      return true;
    });
    if (!allowed) return refused;
  } catch (error) {
    if ((error as { code?: string }).code === 'ER_DUP_ENTRY') return { status: 409, error: 'An account with this email already exists.' };
    throw error;
  }
  return { status: 201, email, password };
}

export async function updateStaff(adminId: number, id: unknown, change: unknown, gateTypes?: unknown): Promise<Result> {
  if (!Number.isInteger(id) || !['on', 'off', 'password', 'gate'].includes(change as string)) return { status: 400, error: 'Choose an account and a change.' };
  const gate = change === 'gate' ? parseGate(gateTypes) : undefined;
  if (change === 'gate' && !gate) return { status: 400, error: 'Choose the gate again.' };

  const password = change === 'password' ? newPassword() : undefined;
  const hash = password && await hashPassword(password);
  return await inTransaction(async (connection) => {
    const [rows] = await connection.execute<RowDataPacket[]>('SELECT id, email, role, active FROM staff WHERE id IN (?, ?) ORDER BY id FOR UPDATE', [adminId, id as number]);
    const staff = rows.find((row) => row.id === id), actor = rows.find((row) => row.id === adminId);
    if (!staff) return { status: 404, error: 'Account not found.' };
    if (!actor?.active || !canManage(actor.role, staff.role)) return refused;
    if (gate) {
      if (staff.role !== 'SCANNER') return { status: 400, error: 'Only gate scanner accounts have a gate.' };
      // The next scan uses the new gate, so nobody needs to sign in again.
      await connection.execute('UPDATE staff SET gate = ? WHERE id = ?', [gate.saved, id as number]);
      await recordAudit(connection, adminId, 'staff_gate_changed', { staffId: id, gate: gate.saved });
      return { status: 200, email: staff.email };
    }
    if (hash) await connection.execute('UPDATE staff SET password_hash = ? WHERE id = ?', [hash, id as number]);
    else await connection.execute('UPDATE staff SET active = ? WHERE id = ?', [change === 'on', id as number]);
    // Signs out every phone using this account straight away.
    if (change !== 'on') await connection.execute('DELETE FROM staff_sessions WHERE staff_id = ?', [id as number]);
    await recordAudit(connection, adminId, { on: 'staff_enabled', off: 'staff_disabled', password: 'staff_password_changed' }[change as 'on'], { staffId: id });
    return { status: 200, email: staff.email, password };
  });
}
