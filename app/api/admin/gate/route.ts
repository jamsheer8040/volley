import { activeGate, setManualCode } from '../../../../src/gate.ts';
import { getStaff, requireAdmin, sameOrigin } from '../../../../src/staff.ts';

export async function GET(request: Request) {
  const denied = await requireAdmin(request);
  if (denied) return denied;
  return Response.json({ manualCode: (await activeGate())?.manualCode ?? false }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PUT(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: 'Invalid origin.' }, { status: 403 });
  const denied = await requireAdmin(request);
  if (denied) return denied;
  const { manualCode } = await request.json().catch(() => null) ?? {};
  if (typeof manualCode !== 'boolean') return Response.json({ error: 'Choose on or off.' }, { status: 400 });
  const staff = await getStaff(request);
  return staff && await setManualCode(staff.id, manualCode) ? Response.json({ saved: true })
    : Response.json({ error: 'No active tournament.' }, { status: 409 });
}
