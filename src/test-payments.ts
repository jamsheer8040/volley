import type { RowDataPacket } from 'mysql2/promise';
import { tokenHash } from './booking-keys.ts';
import { database } from './db.ts';
import { applyPayments } from './payments.ts';

// A live site must set APP_ORIGIN to its own address for checkout to work at all,
// so this can never turn on there even if the flag is copied by mistake.
export function testPaymentsEnabled() {
  if (process.env.TEST_PAYMENTS_ENABLED !== 'true' || process.env.RAZORPAY_KEY_ID?.startsWith('rzp_live_')) return false;
  try { return new URL(process.env.APP_ORIGIN ?? '').hostname === 'localhost'; } catch { return false; }
}

// Treat the booking as paid, through the same steps a real Razorpay payment uses.
export async function simulatePayment(token: string) {
  if (!testPaymentsEnabled()) throw new Error('Simulated payments are disabled.');
  const [[booking]] = await database().execute<(RowDataPacket & { holdId: string; amount: number; currency: string })[]>(
    "SELECT hold_id AS holdId, amount_paise AS amount, currency FROM bookings WHERE access_hash = ? AND channel = 'ONLINE'", [tokenHash(token)],
  );
  if (!booking) return false;
  await applyPayments(booking.holdId, [{
    id: 'test_' + booking.holdId.replaceAll('-', ''), amount: Number(booking.amount), currency: booking.currency,
    status: 'captured', method: 'test', created_at: Math.floor(Date.now() / 1000),
  }]);
  return true;
}
