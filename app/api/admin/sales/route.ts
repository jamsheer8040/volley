import { parseGuestCheckout } from '../../../../src/guest-checkout.ts';
import { parseHoldRequest } from '../../../../src/hold-request.ts';
import { parseManualPayment, salesByStaff, sellTickets } from '../../../../src/manual-sales.ts';
import { asAdmin, asIssuer } from '../../../../src/staff.ts';

export const GET = (request: Request) => asAdmin(request, async () => Response.json({ sales: await salesByStaff() }));

export const POST = (request: Request) => asIssuer(request, async (staffId) => {
  const body = await request.json().catch(() => null) ?? {};
  const hold = parseHoldRequest(body);
  if (!hold) return Response.json({ error: 'Choose a ticket type, category, quantity and match day.' }, { status: 400 });
  const parsed = parseGuestCheckout(body.guest ?? {}, true);
  if ('error' in parsed) return Response.json(parsed, { status: 400 });
  const received = parseManualPayment(body.payment ?? {});
  if ('error' in received) return Response.json(received, { status: 400 });
  const { status, ...result } = await sellTickets(staffId, hold, parsed.guest, received.payment);
  return Response.json(result, { status });
});
