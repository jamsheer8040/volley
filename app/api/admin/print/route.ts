import { asAdmin } from '../../../../src/staff.ts';
import { parsePrintChoice, printTickets } from '../../../../src/ticket-print.ts';

export const GET = (request: Request) => asAdmin(request, async (staffId) => {
  const choice = parsePrintChoice(new URL(request.url).searchParams);
  if ('error' in choice) return Response.json(choice, { status: 400 });
  const result = await printTickets(staffId, choice);
  if ('error' in result) return Response.json(result, { status: 409 });
  return new Response(Buffer.from(result.pdf), {
    headers: { 'Content-Type': 'application/pdf', 'X-Tickets': JSON.stringify({ count: result.count, first: result.first, last: result.last }) },
  });
});
