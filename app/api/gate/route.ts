import { gateSummary, scanTicket } from '../../../src/gate.ts';
import { isCalendarDate } from '../../../src/schedule.ts';
import { getStaff, sameOrigin } from '../../../src/staff.ts';

const headers = { 'Cache-Control': 'no-store' };
const fail = (status: number, error: string) => Response.json({ error }, { status, headers });

export async function GET(request: Request) {
  const staff = await getStaff(request);
  if (!staff) return fail(401, 'Sign in required.');
  if (staff.role === 'ISSUER') return fail(403, 'This account is for issuing tickets. Sign in with a scanner account.');
  const testDate = new URL(request.url).searchParams.get('testDate');
  const summary = await gateSummary(staff.id, isCalendarDate(testDate) ? testDate : undefined);
  return summary ? Response.json(summary, { headers }) : fail(409, 'There is no active tournament.');
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return fail(403, 'Invalid origin.');
  const staff = await getStaff(request);
  if (!staff) return fail(401, 'Sign in required.');
  if (staff.role === 'ISSUER') return fail(403, 'This account is for issuing tickets. Sign in with a scanner account.');
  const { method, value, requestId, testDate } = await request.json().catch(() => null) ?? {};
  if ((method !== 'QR' && method !== 'CODE') || typeof value !== 'string' || !value.trim() || value.length > 500 ||
      typeof requestId !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(requestId)) {
    return fail(400, 'Scan the ticket again.');
  }
  return Response.json(await scanTicket({
    staffId: staff.id, method, value, requestId, testDate: isCalendarDate(testDate) ? testDate : undefined,
  }), { headers });
}
