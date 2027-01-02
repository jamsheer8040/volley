import type { RowDataPacket } from 'mysql2/promise';
import { database } from './db.ts';
import { tokenHash } from './booking-keys.ts';
import type { Channel } from './checkout-holds.ts';
import type { Category } from './inventory.ts';
import type { Pass } from './pass-names.ts';
import { changeNote } from './schedule.ts';

export type BookingStatus = 'PENDING_PAYMENT' | 'PAID' | 'PAYMENT_EXCEPTION' | 'EXPIRED' | 'CANCELLED';

export type Booking = {
  reference: string; status: BookingStatus; name: string; email: string; mobile: string; channel: Channel;
  category: Category; type: 'daily' | 'season'; pass: Pass | null; quantity: number; amountPaise: number;
  expiresAt: string; dates: string[]; notes: { date: string; note: string }[]; tournament: string; venue: string; timeZone: string;
  // A test event's tickets only work while that event is on the website.
  testEvent: boolean; closed: boolean;
  orderId: string | null; ticketCount: number; issue: 'AMOUNT_MISMATCH' | 'SOLD_OUT' | 'DATE_PASSED' | null;
};

type BookingRow = RowDataPacket & Omit<Booking, 'dates' | 'notes' | 'testEvent' | 'closed'> & { holdId: string; kind: string; live: number };

export type BookedDay = { date: string; note: string | null; cancelled: boolean; gateOpen: string | null; gateClose: string | null };

// The match days of one booking. A ticket that came from a cancelled day shows the note of that day.
export async function bookedDays(holdId: string): Promise<BookedDay[]> {
  const [rows] = await database().execute<(RowDataPacket & { date: string; note: string | null; previousDate: string | null; status: string; gateOpen: string | null; gateClose: string | null })[]>(`
    SELECT md.local_date AS date, md.status, md.gate_open AS gateOpen, md.gate_close AS gateClose,
      COALESCE(origin.schedule_note, md.schedule_note) AS note, COALESCE(origin.local_date, md.previous_date) AS previousDate
    FROM checkout_hold_days AS chd JOIN match_days AS md ON md.id = chd.match_day_id LEFT JOIN match_days AS origin ON origin.id = chd.moved_from
    WHERE chd.hold_id = ? ORDER BY md.local_date
  `, [holdId]);
  return rows.map(({ date, note, previousDate, status, gateOpen, gateClose }) => {
    const cancelled = status === 'CANCELLED';
    return { date, note: changeNote(note, previousDate, cancelled), cancelled, gateOpen, gateClose };
  });
}

// A season pass drops its cancelled days. A booking with nothing else left still shows its day.
export function activeDays(days: BookedDay[]) {
  const active = days.filter(({ cancelled }) => !cancelled);
  return active.length ? active : days;
}

export async function readBooking(token: string): Promise<Booking | null> {
  if (!/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const [[row]] = await database().execute<BookingRow[]>(`
    SELECT b.hold_id AS holdId, b.reference, b.amount_paise AS amountPaise,
      IF(b.status = 'PENDING_PAYMENT' AND ch.expires_at <= UTC_TIMESTAMP(3), 'EXPIRED', b.status) AS status,
      cg.name, cg.email, cg.mobile, b.channel, ch.category, ch.ticket_type AS type, ch.pass, ch.quantity, ch.expires_at AS expiresAt,
      b.gateway_order_id AS orderId,
      (SELECT COUNT(*) FROM tickets WHERE tickets.hold_id = b.hold_id) AS ticketCount,
      (SELECT issue FROM payments WHERE payments.hold_id = b.hold_id AND issue <> 'EXTRA_CHARGE' LIMIT 1) AS issue,
      t.name AS tournament, t.venue, t.time_zone AS timeZone, t.kind, t.active AS live
    FROM bookings AS b JOIN checkout_holds AS ch ON ch.id = b.hold_id
    JOIN checkout_guests AS cg ON cg.hold_id = b.hold_id
    JOIN tournaments AS t ON t.id = ch.tournament_id
    WHERE b.access_hash = ?
  `, [tokenHash(token)]);
  if (!row) return null;
  const days = await bookedDays(row.holdId);
  const { holdId: _, kind, live, ...booking } = row;
  return {
    ...booking, testEvent: kind === 'TEST', closed: kind !== 'REAL' && !live, amountPaise: Number(row.amountPaise),
    expiresAt: row.expiresAt.replace(' ', 'T') + 'Z', dates: activeDays(days).map(({ date }) => date),
    notes: days.flatMap(({ date, note }) => note ? [{ date, note }] : []),
  };
}
