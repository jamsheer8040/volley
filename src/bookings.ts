import type { RowDataPacket } from 'mysql2/promise';
import { database } from './db.ts';
import { tokenHash } from './booking-keys.ts';
import type { Channel } from './checkout-holds.ts';
import type { Category } from './inventory.ts';

export type BookingStatus = 'PENDING_PAYMENT' | 'PAID' | 'PAYMENT_EXCEPTION' | 'EXPIRED' | 'CANCELLED';

export type Booking = {
  reference: string; status: BookingStatus; name: string; email: string; mobile: string; channel: Channel;
  category: Category; type: 'daily' | 'season'; quantity: number; amountPaise: number;
  expiresAt: string; dates: string[]; tournament: string; venue: string; timeZone: string;
  orderId: string | null; ticketCount: number; issue: 'AMOUNT_MISMATCH' | 'SOLD_OUT' | 'DATE_PASSED' | null;
};

type BookingRow = RowDataPacket & Omit<Booking, 'dates'> & { holdId: string };

export async function readBooking(token: string): Promise<Booking | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [[row]] = await database().execute<BookingRow[]>(`
    SELECT b.hold_id AS holdId, b.reference, b.amount_paise AS amountPaise,
      IF(b.status = 'PENDING_PAYMENT' AND ch.expires_at <= UTC_TIMESTAMP(3), 'EXPIRED', b.status) AS status,
      cg.name, cg.email, cg.mobile, b.channel, ch.category, ch.ticket_type AS type, ch.quantity, ch.expires_at AS expiresAt,
      b.gateway_order_id AS orderId,
      (SELECT COUNT(*) FROM tickets WHERE tickets.hold_id = b.hold_id) AS ticketCount,
      (SELECT issue FROM payments WHERE payments.hold_id = b.hold_id AND issue <> 'EXTRA_CHARGE' LIMIT 1) AS issue,
      t.name AS tournament, t.venue, t.time_zone AS timeZone
    FROM bookings AS b JOIN checkout_holds AS ch ON ch.id = b.hold_id
    JOIN checkout_guests AS cg ON cg.hold_id = b.hold_id
    JOIN tournaments AS t ON t.id = ch.tournament_id
    WHERE b.access_hash = ?
  `, [tokenHash(token)]);
  if (!row) return null;
  const [days] = await database().execute<(RowDataPacket & { date: string })[]>(`
    SELECT local_date AS date FROM checkout_hold_days JOIN match_days ON match_days.id = match_day_id
    WHERE hold_id = ? ORDER BY local_date
  `, [row.holdId]);
  const { holdId: _, ...booking } = row;
  return {
    ...booking, amountPaise: Number(row.amountPaise),
    expiresAt: row.expiresAt.replace(' ', 'T') + 'Z', dates: days.map(({ date }) => date),
  };
}
