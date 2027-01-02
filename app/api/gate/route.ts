import { gateSummary, scanTicket } from '../../../src/gate.ts';
import { isCategory } from '../../../src/inventory.ts';
import { getStaff, sameOrigin } from '../../../src/staff.ts';

const headers = { 'Cache-Control': 'no-store' };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers });

export async function GET(request: Request) {
  const staff = await getStaff(request);
  if (!staff) return fail(401, 'Sign in required.');
  if (staff.role === 'ISSUER') return fail(403, 'This account is for issuing tickets. Sign in with a scanner account.');
  const summary = await gateSummary(staff.id);
  return summary ? Response.json({ ...summary, gate: staff.gate }, { headers }) : fail(409, 'There is no active tournament.');
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'Invalid origin.');
  const staff = await getStaff(request);
  if (!staff) return fail(401, 'Sign in required.');
  if (staff.role === 'ISSUER') return fail(403, 'This account is for issuing tickets. Sign in with a scanner account.');
  const { method, value, requestId, gate } = await request.json().catch(() => null) ?? {};
  if ((method !== 'QR' && method !== 'CODE') || typeof value !== 'string' || !value.trim() || value.length > 500 ||
      typeof requestId !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(requestId)) {
    return fail(400, 'Scan the ticket again.');
  }
  // A gate fixed on the account always wins over the phone's choice. A new phone has no choice saved, so nothing it sends may stop the scan.
  if (!staff.gate && gate !== undefined && (!Array.isArray(gate) || !gate.length || !gate.every(isCategory))) return fail(400, 'Choose the gate again.');
  return Response.json(await scanTicket({ staffId: staff.id, method, value, requestId, gate: staff.gate ?? gate }), { headers });
}
