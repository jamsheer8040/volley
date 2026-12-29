import { asAdmin } from '../../../../src/staff.ts';
import { writeSerials } from '../../../../src/serials.ts';
import { listPrintable, parsePrintChoice, parseTicketFilter, printTickets } from '../../../../src/ticket-print.ts';

export const GET = (request: Request) => asAdmin(request, async (staffId) => {
  const { searchParams } = new URL(request.url);
  if (searchParams.has('list')) {
    const filter = parseTicketFilter(searchParams);
    return 'error' in filter ? Response.json(filter, { status: 400 }) : Response.json({ tickets: await listPrintable(filter) });
  }
  const choice = parsePrintChoice(searchParams);
  if ('error' in choice) return Response.json(choice, { status: 400 });
  const result = await printTickets(staffId, choice);
  if ('error' in result) return Response.json(result, { status: 409 });
  return new Response(Buffer.from(result.pdf), {
    headers: { 'Content-Type': 'application/pdf', 'X-Tickets': JSON.stringify({ count: result.count, first: result.first, last: result.last, missing: writeSerials(result.missing).slice(0, 1000) }) },
  });
});
