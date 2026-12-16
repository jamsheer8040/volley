import { reconcileOrder } from '../../../../../src/payments.ts';
import { razorpayReady, validWebhook } from '../../../../../src/razorpay.ts';

export async function POST(request: Request) {
  if (!process.env.DATABASE_URL || !razorpayReady()) return new Response(null, { status: 503 });
  const body = await request.text();
  if (!validWebhook(body, request.headers.get('x-razorpay-signature'))) return new Response(null, { status: 401 });
  let payload;
  try { ({ payload } = JSON.parse(body)); } catch { return new Response(null, { status: 400 }); }
  const orderId = payload?.payment?.entity?.order_id ?? payload?.order?.entity?.id;
  try {
    // Orders made elsewhere on the same Razorpay account are acknowledged and ignored.
    if (typeof orderId === 'string') await reconcileOrder(orderId);
    return new Response(null, { status: 200 });
  } catch (error) {
    console.error('Webhook could not be processed:', (error as Error).message);
    return new Response(null, { status: 500 }); // Razorpay sends it again.
  }
}
