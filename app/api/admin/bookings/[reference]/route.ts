import { checkPayment, parseReason, readOfficeBooking, resolvePayment, setTicketBlocked, ticketLink, type OfficeResult } from '../../../../../src/office.ts';
import { asAdmin } from '../../../../../src/staff.ts';

type Context = { params: Promise<{ reference: string }> };

export const GET = (request: Request, { params }: Context) => asAdmin(request, async () => {
  const booking = await readOfficeBooking((await params).reference);
  return booking ? Response.json({ booking }) : Response.json({ error: 'Booking not found.' }, { status: 404 });
});

export const POST = (request: Request, { params }: Context) => asAdmin(request, async (staffId) => {
  const { reference } = await params;
  const { action, ticket, payment, reason: rawReason } = await request.json().catch(() => null) ?? {};
  let result: OfficeResult;
  if (action === 'link') result = await ticketLink(staffId, reference);
  else if (action === 'check') result = await checkPayment(reference);
  else {
    const reason = parseReason(rawReason);
    if (!reason) result = { status: 400, error: 'Write a short reason (3 to 500 characters).' };
    else if (action === 'block' || action === 'unblock') result = await setTicketBlocked(staffId, reference, ticket, action === 'block', reason);
    else if (action === 'settle') result = await resolvePayment(staffId, reference, payment, reason);
    else result = { status: 400, error: 'Unknown action.' };
  }
  const { status, ...body } = result;
  return Response.json(body, { status });
});
