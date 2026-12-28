import { createHash, randomBytes } from 'node:crypto';
import type { RowDataPacket } from 'mysql2/promise';
import { allowAttempt } from './attempt-limit.ts';
import { database } from './db.ts';
import { isCategory, type Category } from './inventory.ts';

export type StaffRole = 'SUPER_ADMIN' | 'ADMIN' | 'SCANNER' | 'ISSUER';
export const isAdmin = (role?: StaffRole) => role === 'ADMIN' || role === 'SUPER_ADMIN';
// The ticket types an account may let in, or null when the phone chooses.
export const readGate = (gate: string | null): Category[] | null => gate ? gate.split(',').filter(isCategory) : null;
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

export const allowLoginAttempt = (email: string) => allowAttempt(email, 10);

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
  const [[staff]] = await database().execute<(RowDataPacket & { id: number; role: StaffRole; gate: string | null })[]>(`
    SELECT staff.id, staff.role, IF(staff.role = 'SCANNER', staff.gate, NULL) AS gate FROM staff_sessions JOIN staff ON staff.id = staff_sessions.staff_id
    WHERE token_hash = ? AND expires_at > UTC_TIMESTAMP() AND staff.active
  `, [digest(token)]);
  return staff && { id: staff.id, role: staff.role, gate: readGate(staff.gate) };
}

export async function revokeSession(request: Request) {
  const token = sessionToken(request);
  if (token) await database().execute('DELETE FROM staff_sessions WHERE token_hash = ?', [digest(token)]);
}

export async function requireAdmin(request: Request) {
  const staff = await getStaff(request);
  if (!staff) return Response.json({ error: 'Sign in required.' }, { status: 401 });
  if (!isAdmin(staff.role)) return Response.json({ error: 'Admin access required.' }, { status: 403 });
}

type Run = (staffId: number, role: StaffRole) => Promise<Response>;
export const asAdmin = (request: Request, run: Run) => asRole(request, ['SUPER_ADMIN', 'ADMIN'], run);
// Ticket issuers handle orders and manual sales. Everything else in the office needs an admin.
export const asIssuer = (request: Request, run: Run) => asRole(request, ['SUPER_ADMIN', 'ADMIN', 'ISSUER'], run);

// Checks the origin for changes and the role for everything, then runs the action.
async function asRole(request: Request, roles: StaffRole[], run: Run) {
  const refuse = (error: string, status: number) => Response.json({ error }, { status });
  if (request.method !== 'GET' && !sameOrigin(request)) return refuse('Invalid origin.', 403);
  const staff = await getStaff(request);
  if (!staff) return refuse('Sign in required.', 401);
  if (!roles.includes(staff.role)) return refuse(roles.includes('ISSUER') ? 'This account cannot issue tickets.' : 'Admin access required.', 403);
  const response = await run(staff.id, staff.role);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}
