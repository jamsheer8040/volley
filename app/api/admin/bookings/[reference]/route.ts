import { cancelSale, issueOrder, parseManualPayment, releaseOrder } from '../../../../../src/manual-sales.ts';
import { checkPayment, parseReason, readOfficeBooking, resolvePayment, setTicketBlocked, ticketLink, type OfficeResult } from '../../../../../src/office.ts';
import { asIssuer, isAdmin } from '../../../../../src/staff.ts';

type Context = { params: Promise<{ reference: string }> };

export const GET = (request: Request, { params }: Context) => asIssuer(request, async (_, role) => {
  const booking = await readOfficeBooking((await params).reference, !isAdmin(role));
  return booking ? Response.json({ booking }) : Response.json({ error: 'Booking not found.' }, { status: 404 });
});

export const POST = (request: Request, { params }: Context) => asIssuer(request, async (staffId, role) => {
  const { reference } = await params;
  const body = await request.json().catch(() => null) ?? {};
  const { status, ...result } = await act(staffId, isAdmin(role), reference, body);
  return Response.json(result, { status });
});

async function act(staffId: number, admin: boolean, reference: string, body: Record<string, unknown>): Promise<OfficeResult> {
  const { action } = body;
  if (action === 'link') return await ticketLink(staffId, reference, !admin);
  if (action === 'issue') {
    const parsed = parseManualPayment(body);
    return 'error' in parsed ? { status: 400, error: parsed.error } : await issueOrder(staffId, reference, parsed.payment);
  }
  if (!admin && action !== 'release') return { status: 403, error: 'Admin access required.' };
  if (action === 'check') return await checkPayment(reference);
  const reason = parseReason(body.reason);
  if (!reason) return { status: 400, error: 'Write a short reason (3 to 500 characters).' };
  if (action === 'release') return await releaseOrder(staffId, reference, reason);
  if (action === 'cancel') return await cancelSale(staffId, reference, reason);
  if (action === 'block' || action === 'unblock') return await setTicketBlocked(staffId, reference, body.ticket, action === 'block', reason);
  if (action === 'settle') return await resolvePayment(staffId, reference, body.payment, reason);
  return { status: 400, error: 'Unknown action.' };
}
