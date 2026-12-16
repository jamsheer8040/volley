import { allowAttempt } from '../../../../../src/attempt-limit.ts';
import { readBooking } from '../../../../../src/bookings.ts';
import { reconcileOrder } from '../../../../../src/payments.ts';
import { razorpayReady } from '../../../../../src/razorpay.ts';
import { sameOrigin } from '../../../../../src/staff.ts';

const headers = { 'Cache-Control': 'no-store' };

// Ask Razorpay for the latest result, then report this booking's status.
export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  if (!process.env.DATABASE_URL) return Response.json({ error: 'Unavailable.' }, { status: 503, headers });
  if (!sameOrigin(request)) return Response.json({ error: 'Invalid origin.' }, { status: 403, headers });
  const { token } = await params;
  let booking = await readBooking(token);
  if (!booking) return Response.json({ error: 'Booking not found.' }, { status: 404, headers });
  if (booking.orderId && (booking.status === 'PENDING_PAYMENT' || booking.status === 'EXPIRED') && razorpayReady()) {
    if (!await allowAttempt('status:' + token, 100)) return Response.json({ error: 'Too many checks. Try again later.' }, { status: 429, headers });
    try {
      await reconcileOrder(booking.orderId);
      booking = await readBooking(token);
    } catch (error) {
      console.error('Could not check payment:', (error as Error).message);
      return Response.json({ error: 'The payment could not be checked. Please try again.' }, { status: 502, headers });
    }
  }
  return Response.json({ status: booking!.status }, { headers });
}
