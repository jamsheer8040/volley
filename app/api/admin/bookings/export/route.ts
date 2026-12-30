import { exportBookings } from '../../../../../src/office.ts';
import { asAdmin } from '../../../../../src/staff.ts';

export const GET = (request: Request) => asAdmin(request, async (staffId) => {
  const agent = new URL(request.url).searchParams.get('agent') || null;
  if (agent && !/^[1-9]\d{0,14}$/.test(agent)) return Response.json({ error: 'Choose an agent.' }, { status: 400 });
  return new Response(await exportBookings(staffId, agent ? Number(agent) : null), {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="bookings-${agent ? `agent-${agent}-` : ''}${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
});
