import { findBookings } from '../../../../src/office.ts';
import { asIssuer, isAdmin } from '../../../../src/staff.ts';

// POST keeps customer names, emails and mobile numbers out of addresses and server logs.
export const POST = (request: Request) => asIssuer(request, async (_, role) => {
  const { search = '', filter = 'all', agent = null } = await request.json().catch(() => null) ?? {};
  if (typeof search !== 'string' || search.length > 254) return Response.json({ error: 'Enter a shorter search.' }, { status: 400 });
  if (filter !== 'all' && filter !== 'orders' && filter !== 'problems') return Response.json({ error: 'Unknown filter.' }, { status: 400 });
  if (agent !== null && !(Number.isSafeInteger(agent) && agent > 0)) return Response.json({ error: 'Choose an agent.' }, { status: 400 });
  return Response.json(await findBookings(search, filter, !isAdmin(role), agent));
});
