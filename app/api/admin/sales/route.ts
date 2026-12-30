import { parseGuestCheckout } from '../../../../src/guest-checkout.ts';
import { parseHoldRequest } from '../../../../src/hold-request.ts';
import { couponAgents } from '../../../../src/agents.ts';
import { directSalesOn, parseCouponSale, parseManualPayment, salesByStaff, sellFromCoupons, sellTickets } from '../../../../src/manual-sales.ts';
import { asAdmin, asIssuer } from '../../../../src/staff.ts';

// Everyone who issues tickets sees the agents' books. Only admins see the sales totals.
export const GET = (request: Request) => new URL(request.url).searchParams.has('agents')
  ? asIssuer(request, async () => Response.json({ agents: await couponAgents(), directSales: await directSalesOn() }))
  : asAdmin(request, async () => Response.json({ sales: await salesByStaff() }));

export const POST = (request: Request) => asIssuer(request, async (staffId) => {
  const body = await request.json().catch(() => null) ?? {};
  if (body.bookId !== undefined) {
    const coupons = parseCouponSale(body);
    if (!coupons) return Response.json({ error: 'Choose the agent, the book and the coupons.' }, { status: 400 });
    const buyer = parseGuestCheckout(body.guest ?? {}, true);
    if ('error' in buyer) return Response.json(buyer, { status: 400 });
    const paid = body.payment?.method === 'cash' || body.payment?.method === 'upi' ? parseManualPayment(body.payment) : { error: 'Confirm the payment first. Choose Cash or UPI.' };
    if ('error' in paid) return Response.json(paid, { status: 400 });
    const { status, ...result } = await sellFromCoupons(staffId, coupons, buyer.guest, paid.payment);
    return Response.json(result, { status });
  }
  const hold = parseHoldRequest(body);
  if (!hold) return Response.json({ error: 'Choose a ticket type, category, quantity and match day.' }, { status: 400 });
  const parsed = parseGuestCheckout(body.guest ?? {}, true);
  if ('error' in parsed) return Response.json(parsed, { status: 400 });
  const received = parseManualPayment(body.payment ?? {});
  if ('error' in received) return Response.json(received, { status: 400 });
  const { status, ...result } = await sellTickets(staffId, hold, parsed.guest, received.payment);
  return Response.json(result, { status });
});
