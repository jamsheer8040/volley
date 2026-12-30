import { eventFrom } from '../../../../src/db.ts';
import { asAdmin } from '../../../../src/staff.ts';
import { parseTicketNumbers, readTicketNumbers, saveTicketNumbers } from '../../../../src/ticket-numbers.ts';

export const GET = (request: Request) => asAdmin(request, async () => Response.json({ numbers: await readTicketNumbers(eventFrom(request)) }));

export const PUT = (request: Request) => asAdmin(request, async (staffId) => {
  const chosen = parseTicketNumbers(await request.json().catch(() => null) ?? {});
  if ('error' in chosen) return Response.json(chosen, { status: 400 });
  const result = await saveTicketNumbers(staffId, chosen, eventFrom(request));
  return Response.json(result, { status: 'error' in result ? 409 : 200 });
});
