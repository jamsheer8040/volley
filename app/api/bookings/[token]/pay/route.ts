import { allowAttempt } from '../../../../../src/attempt-limit.ts';
import { startPayment } from '../../../../../src/payments.ts';
import { razorpayReady } from '../../../../../src/razorpay.ts';
import { sameOrigin } from '../../../../../src/staff.ts';

const headers = { 'Cache-Control': 'no-store' };

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  if (!process.env.DATABASE_URL || !razorpayReady()) return Response.json({ error: 'Online payment is not open yet.' }, { status: 503, headers });
  if (!sameOrigin(request)) return Response.json({ error: 'Invalid origin.' }, { status: 403, headers });
  const { token } = await params;
  if (!await allowAttempt('pay:' + token, 20)) return Response.json({ error: 'Too many attempts. Try again later.' }, { status: 429, headers });
  try {
    const { status, ...body } = await startPayment(token);
    return Response.json(body, { status, headers });
  } catch (error) {
    console.error('Could not start payment:', (error as Error).message);
    return Response.json({ error: 'Payment could not start. Please try again.' }, { status: 502, headers });
  }
}
