import { asAdmin } from '../../../../src/staff.ts';
import { ticketList, ticketListCsv } from '../../../../src/ticket-list.ts';

export const GET = (request: Request) => asAdmin(request, async (staffId) => {
  const { searchParams } = new URL(request.url), agent = searchParams.get('agent') || null;
  if (agent && !/^\d{1,15}$/.test(agent)) return Response.json({ error: 'Choose an agent.' }, { status: 400 });
  const only = agent ? Number(agent) : null;
  return searchParams.has('csv') ? new Response(await ticketListCsv(staffId, only), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="ticket-list.csv"' },
  }) : Response.json({ tickets: await ticketList(only) });
});
