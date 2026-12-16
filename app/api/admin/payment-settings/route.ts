import { parsePaymentSettings, readPaymentSettings, savePaymentSettings } from '../../../../src/payment-settings.ts';
import { razorpayReady } from '../../../../src/razorpay.ts';
import { asAdmin } from '../../../../src/staff.ts';

export const GET = (request: Request) => asAdmin(request, async () => Response.json({
  settings: await readPaymentSettings(), onlineReady: razorpayReady(),
}));

export const PUT = (request: Request) => asAdmin(request, async (staffId) => {
  const parsed = parsePaymentSettings(await request.json().catch(() => null) ?? {});
  if ('error' in parsed) return Response.json(parsed, { status: 400 });
  return await savePaymentSettings(staffId, parsed.settings) ? Response.json({ saved: true })
    : Response.json({ error: 'No active tournament.' }, { status: 409 });
});
