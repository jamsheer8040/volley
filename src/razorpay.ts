import { createHmac, timingSafeEqual } from 'node:crypto';

export type GatewayPayment = {
  id: string; amount: number; currency: string; method: string | null; created_at: number;
  status: 'created' | 'authorized' | 'captured' | 'refunded' | 'failed';
};

export const razorpayReady = () => Boolean(process.env.RAZORPAY_KEY_ID && process.env.RAZORPAY_KEY_SECRET);

async function call(path: string, body?: unknown) {
  const key = Buffer.from(`${process.env.RAZORPAY_KEY_ID}:${process.env.RAZORPAY_KEY_SECRET}`).toString('base64');
  const response = await fetch('https://api.razorpay.com/v1' + path, {
    method: body ? 'POST' : 'GET',
    headers: { Authorization: 'Basic ' + key, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
    cache: 'no-store',
    // Razorpay expects webhook replies within 5 seconds, and they wait on this call.
    signal: AbortSignal.timeout(4000),
  });
  if (!response.ok) throw new Error(`Razorpay request failed with status ${response.status}.`);
  return await response.json();
}

export async function createOrder(amount: number, currency: string, receipt: string): Promise<string> {
  const order = await call('/orders', {
    amount, currency, receipt,
    // Razorpay returns money it could not capture within these limits (minutes).
    payment: { capture: 'automatic', capture_options: { automatic_expiry_period: 60, manual_expiry_period: 1440, refund_speed: 'normal' } },
  });
  if (typeof order?.id !== 'string' || order.amount !== amount || order.currency !== currency) {
    throw new Error('Razorpay returned an unexpected order.');
  }
  return order.id;
}

export async function orderPayments(orderId: string): Promise<GatewayPayment[]> {
  const result = await call(`/orders/${encodeURIComponent(orderId)}/payments`);
  if (!Array.isArray(result?.items)) throw new Error('Razorpay returned an unexpected payment list.');
  return result.items;
}

export function validWebhook(body: string, signature: string | null) {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret || !signature) return false;
  const expected = Buffer.from(createHmac('sha256', secret).update(body).digest('hex'));
  const received = Buffer.from(signature);
  return received.length === expected.length && timingSafeEqual(received, expected);
}
