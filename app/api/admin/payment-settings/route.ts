import { eventFrom } from '../../../../src/db.ts';
import { parsePaymentSettings, readPaymentSettings, savePaymentSettings } from '../../../../src/payment-settings.ts';
import { razorpayReady } from '../../../../src/razorpay.ts';
import { asAdmin } from '../../../../src/staff.ts';

export const GET = (request: Request) => asAdmin(request, async () => {
  const settings = await readPaymentSettings(eventFrom(request));
  return settings ? Response.json({ settings, onlineReady: razorpayReady() }) : Response.json({ error: 'This event is no longer open. Refresh the page.' }, { status: 409 });
});

export const PUT = (request: Request) => asAdmin(request, async (staffId) => {
  const parsed = parsePaymentSettings(await request.json().catch(() => null) ?? {});
  if ('error' in parsed) return Response.json(parsed, { status: 400 });
  return await savePaymentSettings(staffId, parsed.settings, eventFrom(request)) ? Response.json({ saved: true })
    : Response.json({ error: 'This event is no longer open. Refresh the page.' }, { status: 409 });
});
