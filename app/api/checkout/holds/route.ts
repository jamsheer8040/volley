import { createHold } from '../../../../src/checkout-holds.ts';
import { isCategory } from '../../../../src/inventory.ts';
import { isCalendarDate } from '../../../../src/schedule.ts';
import { sameOrigin } from '../../../../src/staff.ts';
import { parseGuestCheckout } from '../../../../src/guest-checkout.ts';

const noCache = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
  if (!process.env.DATABASE_URL || process.env.CHECKOUT_HOLDS_ENABLED !== 'true') {
    return Response.json({ error: 'Reservations are unavailable.' }, { status: 503, headers: noCache });
  }
  if (!sameOrigin(request)) return Response.json({ error: 'Invalid origin.' }, { status: 403, headers: noCache });
  const { id, type, category, quantity, date, guest } = await request.json().catch(() => null) ?? {};
  const validId = typeof id === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
  if (!validId || !isCategory(category) || !Number.isInteger(quantity) || quantity < 1 || quantity > 99 ||
      (type === 'daily' ? !isCalendarDate(date) : type !== 'season' || date != null)) {
    return Response.json({ error: 'Provide a reservation key, category, quantity and valid ticket dates.' }, { status: 400, headers: noCache });
  }
  const parsed = guest === undefined ? undefined : parseGuestCheckout(guest ?? {});
  if (parsed && 'error' in parsed) return Response.json(parsed, { status: 400, headers: noCache });
  const { status, ...body } = await createHold(type === 'daily'
    ? { id: id.toLowerCase(), type, category, quantity, date }
    : { id: id.toLowerCase(), type: 'season', category, quantity, date: null }, parsed?.guest);
  return Response.json(body, { status, headers: noCache });
}
