import type { RowDataPacket } from 'mysql2/promise';
import { bookedDays, readBooking, type BookedDay, type Booking } from './bookings.ts';
import { tokenHash } from './booking-keys.ts';
import { database } from './db.ts';
import { ticketCode, ticketQrToken } from './ticket-keys.ts';

export type Ticket = { number: string; serial: number; qr: string; code: string };
export type TicketSet = {
  booking: Booking; tickets: Ticket[]; unitPricePaise: number; test: boolean;
  days: BookedDay[];
};

type TicketRow = RowDataPacket & { id: string; holdId: string; sequence: number; serial: number; attempt: number; unitPricePaise: number; method: string | null };

// Blocked tickets are left out, so they cannot be downloaded again.
export async function readTickets(token: string): Promise<TicketSet | null> {
  const booking = await readBooking(token);
  if (booking?.status !== 'PAID' || booking.closed) return null;
  const [rows] = await database().execute<TicketRow[]>(`
    SELECT tickets.id, tickets.hold_id AS holdId, tickets.sequence, tickets.serial, tickets.code_attempt AS attempt, ch.unit_price_paise AS unitPricePaise, payments.method
    FROM bookings AS b JOIN checkout_holds AS ch ON ch.id = b.hold_id JOIN tickets ON tickets.hold_id = b.hold_id
    LEFT JOIN payments ON payments.id = b.fulfilled_payment_id
    WHERE b.access_hash = ? AND tickets.status = 'VALID' ORDER BY tickets.sequence
  `, [tokenHash(token)]);
  if (!rows.length) return null;
  const days = await bookedDays(rows[0].holdId);
  return {
    booking, days, unitPricePaise: rows[0].unitPricePaise, test: booking.testEvent || rows[0].method === 'test',
    tickets: rows.map(({ id, sequence, serial, attempt }) => ({
      number: `${booking.reference}-${String(sequence).padStart(2, '0')}`, serial, qr: ticketQrToken(id), code: ticketCode(id, attempt),
    })),
  };
}
