import type { RowDataPacket } from 'mysql2/promise';
import { readBooking, type Booking } from './bookings.ts';
import { tokenHash } from './booking-keys.ts';
import { database } from './db.ts';
import { ticketCode, ticketQrToken } from './ticket-keys.ts';

export type Ticket = { number: string; qr: string; code: string };
export type TicketSet = {
  booking: Booking; tickets: Ticket[]; unitPricePaise: number; test: boolean;
  days: { date: string; gateOpen: string | null; gateClose: string | null; note: string | null }[];
};

type TicketRow = RowDataPacket & { id: string; sequence: number; attempt: number; unitPricePaise: number; method: string | null };

// Blocked tickets are left out, so they cannot be downloaded again.
export async function readTickets(token: string): Promise<TicketSet | null> {
  const booking = await readBooking(token);
  if (booking?.status !== 'PAID') return null;
  const [rows] = await database().execute<TicketRow[]>(`
    SELECT tickets.id, tickets.sequence, tickets.code_attempt AS attempt, ch.unit_price_paise AS unitPricePaise, payments.method
    FROM bookings AS b JOIN checkout_holds AS ch ON ch.id = b.hold_id JOIN tickets ON tickets.hold_id = b.hold_id
    LEFT JOIN payments ON payments.id = b.fulfilled_payment_id
    WHERE b.access_hash = ? AND tickets.status = 'VALID' ORDER BY tickets.sequence
  `, [tokenHash(token)]);
  if (!rows.length) return null;
  const [days] = await database().execute<(RowDataPacket & TicketSet['days'][number])[]>(`
    SELECT md.local_date AS date, md.gate_open AS gateOpen, md.gate_close AS gateClose, md.schedule_note AS note
    FROM bookings AS b JOIN checkout_hold_days AS chd ON chd.hold_id = b.hold_id JOIN match_days AS md ON md.id = chd.match_day_id
    WHERE b.access_hash = ? ORDER BY md.local_date
  `, [tokenHash(token)]);
  return {
    booking, days, unitPricePaise: rows[0].unitPricePaise, test: rows[0].method === 'test',
    tickets: rows.map(({ id, sequence, attempt }) => ({
      number: `${booking.reference}-${String(sequence).padStart(2, '0')}`, qr: ticketQrToken(id), code: ticketCode(id, attempt),
    })),
  };
}
