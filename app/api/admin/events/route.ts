import { disableTestEvent, startTestEvent } from '../../../../src/events.ts';
import { asAdmin } from '../../../../src/staff.ts';

export const POST = (request: Request) => asAdmin(request, async (staffId, role) => {
  if (role !== 'SUPER_ADMIN') return Response.json({ error: 'Only a super admin can change which event is live.' }, { status: 403 });
  const { action } = await request.json().catch(() => null) ?? {};
  if (action !== 'disable_test' && action !== 'start_test') return Response.json({ error: 'Choose what to change.' }, { status: 400 });
  const { status, ...body } = action === 'disable_test' ? await disableTestEvent(staffId) : await startTestEvent(staffId);
  return Response.json(body, { status });
});
