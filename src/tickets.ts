import type { RowDataPacket } from 'mysql2/promise';
import { withCoupon } from './agents.ts';
import { bookedDays, readBooking, type BookedDay, type Booking } from './bookings.ts';
import { tokenHash } from './booking-keys.ts';
import { database } from './db.ts';
import { ticketCode, ticketQrToken } from './ticket-keys.ts';

// "label" is the whole ticket number: the secret code of the event and the serial number.
// "coupon" is the paper coupon this ticket confirms. It is shown in the app only, never on the ticket itself.
export type Ticket = { number: string; serial: number; label: string; coupon: string | null; qr: string; code: string };
export type TicketSet = {
  booking: Booking; tickets: Ticket[]; unitPricePaise: number; test: boolean;
  days: BookedDay[];
};

type TicketRow = RowDataPacket & { id: string; holdId: string; sequence: number; serial: number; label: string; coupon: string | null; attempt: number; unitPricePaise: number; method: string | null };

// Blocked tickets are left out, so they cannot be downloaded again.
export async function readTickets(token: string): Promise<TicketSet | null> {
  const booking = await readBooking(token);
  if (booking?.status !== 'PAID' || booking.closed) return null;
  const [rows] = await database().execute<TicketRow[]>(`
    SELECT tickets.id, tickets.hold_id AS holdId, tickets.sequence, tickets.serial, CONCAT(tickets.serial_code, tickets.serial) AS label, c.name AS coupon, tickets.code_attempt AS attempt, ch.unit_price_paise AS unitPricePaise, payments.method
    FROM bookings AS b JOIN checkout_holds AS ch ON ch.id = b.hold_id JOIN tickets ON tickets.hold_id = b.hold_id
    LEFT JOIN payments ON payments.id = b.fulfilled_payment_id ${withCoupon}
    WHERE b.access_hash = ? AND tickets.status = 'VALID' ORDER BY tickets.sequence
  `, [tokenHash(token)]);
  if (!rows.length) return null;
  const days = await bookedDays(rows[0].holdId);
  return {
    booking, days, unitPricePaise: rows[0].unitPricePaise, test: booking.testEvent || rows[0].method === 'test',
    tickets: rows.map(({ id, sequence, serial, label, coupon, attempt }) => ({
      number: `${booking.reference}-${String(sequence).padStart(2, '0')}`, serial, label, coupon, qr: ticketQrToken(id), code: ticketCode(id, attempt),
    })),
  };
}
