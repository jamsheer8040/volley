import { allowAttempt } from '../../../../src/attempt-limit.ts';
import { hasAppSecret } from '../../../../src/booking-keys.ts';
import { createHold } from '../../../../src/checkout-holds.ts';
import { isCategory } from '../../../../src/inventory.ts';
import { isCalendarDate } from '../../../../src/schedule.ts';
import { sameOrigin } from '../../../../src/staff.ts';
import { parseGuestCheckout } from '../../../../src/guest-checkout.ts';

const noCache = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
  if (!process.env.DATABASE_URL || process.env.CHECKOUT_HOLDS_ENABLED !== 'true' || !hasAppSecret()) {
    return Response.json({ error: 'Reservations are unavailable.' }, { status: 503, headers: noCache });
  }
  if (!sameOrigin(request)) return Response.json({ error: 'Invalid origin.' }, { status: 403, headers: noCache });
  const { id, type, category, quantity, date, guest } = await request.json().catch(() => null) ?? {};
  const validId = typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
  if (!validId || !isCategory(category) || !Number.isInteger(quantity) || quantity < 1 || quantity > 99 ||
      (type === 'daily' ? !isCalendarDate(date) : type !== 'season' || date != null)) {
    return Response.json({ error: 'Provide a reservation key, category, quantity and valid ticket dates.' }, { status: 400, headers: noCache });
  }
  const parsed = parseGuestCheckout(guest ?? {});
  if ('error' in parsed) return Response.json(parsed, { status: 400, headers: noCache });
  // Many phones share one mobile network address, so that limit is much looser than the contact limits.
  const address = request.headers.get('x-forwarded-for')?.split(',').at(-1)?.trim();
  const allowed = await Promise.all([
    allowAttempt('checkout:email:' + parsed.guest.email, 10),
    allowAttempt('checkout:mobile:' + parsed.guest.mobile, 10),
    ...(address ? [allowAttempt('checkout:address:' + address, 100)] : []),
  ]);
  if (allowed.includes(false)) {
    return Response.json({ error: 'Too many booking attempts. Try again in 15 minutes.' }, { status: 429, headers: noCache });
  }
  const { status, ...body } = await createHold(type === 'daily'
    ? { id: id.toLowerCase(), type, category, quantity, date }
    : { id: id.toLowerCase(), type: 'season', category, quantity, date: null }, parsed.guest);
  return Response.json(body, { status, headers: noCache });
}
