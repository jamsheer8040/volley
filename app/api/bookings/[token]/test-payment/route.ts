import { sameOrigin } from '../../../../../src/staff.ts';
import { simulatePayment, testPaymentsEnabled } from '../../../../../src/test-payments.ts';

const headers = { 'Cache-Control': 'no-store' };

export async function POST(request: Request, { params }: { params: Promise<{ token: string }> }) {
  if (!process.env.DATABASE_URL || !testPaymentsEnabled()) return Response.json({ error: 'Not found.' }, { status: 404, headers });
  if (!sameOrigin(request)) return Response.json({ error: 'Invalid origin.' }, { status: 403, headers });
  const { token } = await params;
  return await simulatePayment(token)
    ? Response.json({ simulated: true }, { headers })
    : Response.json({ error: 'Booking not found.' }, { status: 404, headers });
}
