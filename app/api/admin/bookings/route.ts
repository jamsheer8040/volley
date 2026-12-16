import { findBookings } from '../../../../src/office.ts';
import { asAdmin } from '../../../../src/staff.ts';

// POST keeps customer names, emails and mobile numbers out of addresses and server logs.
export const POST = (request: Request) => asAdmin(request, async () => {
  const { search = '', problemsOnly = false } = await request.json().catch(() => null) ?? {};
  if (typeof search !== 'string' || search.length > 254) return Response.json({ error: 'Enter a shorter search.' }, { status: 400 });
  return Response.json(await findBookings(search, problemsOnly === true));
});
