import { allowAttempt } from '../../../../src/attempt-limit.ts';
import { hasAppSecret } from '../../../../src/booking-keys.ts';
import { createHold } from '../../../../src/checkout-holds.ts';
import { parseHoldRequest } from '../../../../src/hold-request.ts';
import { sameOrigin } from '../../../../src/staff.ts';
import { parseGuestCheckout } from '../../../../src/guest-checkout.ts';

const noCache = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
  if (!process.env.DATABASE_URL || process.env.CHECKOUT_HOLDS_ENABLED !== 'true' || !hasAppSecret()) {
    return Response.json({ error: 'Reservations are unavailable.' }, { status: 503, headers: noCache });
  }
  if (!sameOrigin(request)) return Response.json({ error: 'Invalid origin.' }, { status: 403, headers: noCache });
  const body = await request.json().catch(() => null) ?? {};
  const hold = parseHoldRequest(body);
  if (!hold) {
    return Response.json({ error: 'Provide a reservation key, category, quantity and valid ticket dates.' }, { status: 400, headers: noCache });
  }
  const parsed = parseGuestCheckout(body.guest ?? {});
  if ('error' in parsed) return Response.json(parsed, { status: 400, headers: noCache });
  // Many phones share one mobile network address, so that limit is much looser than the contact limits.
  const address = request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim();
  const allowed = await Promise.all([
    // Customers without an email must not share one limit.
    ...(parsed.guest.email ? [allowAttempt('checkout:email:' + parsed.guest.email, 10)] : []),
    allowAttempt('checkout:mobile:' + parsed.guest.mobile, 10),
    ...(address ? [allowAttempt('checkout:address:' + address, 100)] : []),
  ]);
  if (allowed.includes(false)) {
    return Response.json({ error: 'Too many booking attempts. Try again in 15 minutes.' }, { status: 429, headers: noCache });
  }
  const { status, ...result } = await createHold(hold, parsed.guest);
  return Response.json(result, { status, headers: noCache });
}
