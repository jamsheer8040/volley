import { randomUUID } from 'node:crypto';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { recordAudit } from './audit.ts';
import { placeHold, type HoldRequest } from './checkout-holds.ts';
import { database, withActiveTournamentLock, type ActiveTournament } from './db.ts';
import type { GuestCheckout } from './guest-checkout.ts';
import { issueTicket, lateIssue, lockBooking } from './payments.ts';

export type ManualMethod = 'cash' | 'upi' | 'bank';
export type ManualPayment = { method: ManualMethod; reference: string | null; amountPaise: number };
export type SaleResult = { status: number; error?: string; reference?: string };

// Thrown inside the transaction, so a refused sale leaves nothing behind.
class Refused extends Error {
  status: number;
  constructor(message: string, status = 409) { super(message); this.status = status; }
}
const noTournament: SaleResult = { status: 409, error: 'There is no active tournament.' };

async function sale(run: (connection: PoolConnection, tournament: ActiveTournament) => Promise<SaleResult>): Promise<SaleResult> {
  try {
    return await withActiveTournamentLock(run) ?? noTournament;
  } catch (error) {
    if (error instanceof Refused) return { status: error.status, error: error.message };
    throw error;
  }
}

export function parseManualPayment(body: Record<string, unknown>): { payment: ManualPayment } | { error: string } {
  const { method, amountPaise } = body;
  if (method !== 'cash' && method !== 'upi' && method !== 'bank') return { error: 'Choose how the money was received.' };
  if (typeof amountPaise !== 'number' || !Number.isInteger(amountPaise) || amountPaise < 1) return { error: 'Enter the amount received.' };
  if (method === 'cash') return { payment: { method, reference: null, amountPaise } };
  const reference = typeof body.reference === 'string' ? body.reference.replace(/[\s-]/g, '').toUpperCase() : '';
  // Payment apps also show their own longer IDs. Only the 12-digit number is the same on both sides,
  // so accepting anything else would let one payment be used twice.
  if (method === 'upi' && !/^\d{12}$/.test(reference)) return { error: 'Enter the 12-digit UPI reference number (UTR) from your own bank or UPI app.' };
  if (method === 'bank' && !/^[A-Z0-9]{6,30}$/.test(reference)) return { error: 'Enter the bank reference number (UTR).' };
  return { payment: { method, reference, amountPaise } };
}

async function settle(connection: PoolConnection, tournament: ActiveTournament, holdId: string, staffId: number, payment: ManualPayment) {
  const booking = await lockBooking(connection, holdId, tournament.id);
  if (!booking || booking.channel === 'ONLINE') throw new Refused('Order not found.', 404);
  if (booking.status !== 'PENDING_PAYMENT') {
    throw new Refused(booking.status === 'PAID' ? 'Tickets were already issued for this order.' : 'This order was cancelled.');
  }
  if (payment.amountPaise !== Number(booking.amountPaise)) throw new Refused(`The amount received must be exactly ₹${Number(booking.amountPaise) / 100}.`);
  if (payment.reference) {
    const [[used]] = await connection.execute<RowDataPacket[]>(
      'SELECT b.reference FROM payments AS p JOIN bookings AS b ON b.hold_id = p.hold_id WHERE p.active_reference = ?', [payment.reference],
    );
    if (used) throw new Refused(`This payment reference was already used for booking ${used.reference}.`);
  }
  if (!booking.holdActive) {
    const issue = await lateIssue(connection, holdId, booking, tournament.timeZone);
    if (issue) throw new Refused(issue === 'SOLD_OUT' ? 'This order expired and there are not enough places left.' : 'This order expired and a match day on it is no longer on sale.');
  }
  const id = 'manual_' + randomUUID().replaceAll('-', '');
  await connection.execute(`
    INSERT INTO payments (id, hold_id, amount_paise, currency, status, method, provider_created_at, recorded_at, recorded_by, bank_reference, active_reference)
    VALUES (?, ?, ?, ?, 'captured', ?, UTC_TIMESTAMP(), UTC_TIMESTAMP(3), ?, ?, ?)
  `, [id, holdId, payment.amountPaise, booking.currency, payment.method, staffId, payment.reference, payment.reference]);
  await connection.execute("UPDATE bookings SET status = 'PAID', paid_at = UTC_TIMESTAMP(3), fulfilled_payment_id = ? WHERE hold_id = ?", [id, holdId]);
  for (let sequence = 1; sequence <= booking.quantity; sequence++) await issueTicket(connection, tournament.id, holdId, sequence);
  await recordAudit(connection, staffId, 'tickets_issued', { payment: id, method: payment.method }, holdId);
}

async function findHold(connection: PoolConnection, reference: string) {
  const [[row]] = await connection.execute<(RowDataPacket & { holdId: string })[]>('SELECT hold_id AS holdId FROM bookings WHERE reference = ? FOR UPDATE', [reference]);
  if (!row) throw new Refused('Order not found.', 404);
  return row.holdId;
}

// Staff confirmed the money for a WhatsApp order.
export const issueOrder = (staffId: number, reference: string, payment: ManualPayment) => sale(async (connection, tournament) => {
  await settle(connection, tournament, await findHold(connection, reference), staffId, payment);
  return { status: 200, reference };
});

// The customer paid the organizer directly, so the booking, payment and tickets are made together.
export const sellTickets = (staffId: number, request: HoldRequest, guest: GuestCheckout, payment: ManualPayment) => sale(async (connection, tournament) => {
  // A lost reply makes the form send the same sale again.
  const [[earlier]] = await connection.execute<RowDataPacket[]>(`
    SELECT b.reference, b.channel, p.recorded_by AS staffId FROM bookings AS b LEFT JOIN payments AS p ON p.id = b.fulfilled_payment_id WHERE b.hold_id = ?
  `, [request.id]);
  if (earlier) {
    if (earlier.channel === 'OFFICE' && earlier.staffId === staffId) return { status: 200, reference: earlier.reference };
    throw new Refused('This sale was already saved.');
  }
  const placed = await placeHold(connection, tournament, request, guest, 'OFFICE');
  if (!('hold' in placed) || !placed.hold) throw new Refused(('error' in placed && placed.error) || 'The tickets could not be reserved.', placed.status);
  await settle(connection, tournament, request.id, staffId, payment);
  return { status: 201, reference: placed.hold.reference };
});

// Puts the places of an unpaid WhatsApp order back on sale.
export const releaseOrder = (staffId: number, reference: string, reason: string) => sale(async (connection, tournament) => {
  const holdId = await findHold(connection, reference);
  const booking = await lockBooking(connection, holdId, tournament.id);
  if (booking?.channel !== 'WHATSAPP') throw new Refused('Order not found.', 404);
  if (booking.status !== 'PENDING_PAYMENT') throw new Refused('Only an unpaid order can be released.');
  await close(connection, holdId);
  await recordAudit(connection, staffId, 'order_released', { reason }, holdId);
  return { status: 200, reference };
});

// Undoes a manual sale completely. Any refund is made outside this app.
export const cancelSale = (staffId: number, reference: string, reason: string) => sale(async (connection, tournament) => {
  const holdId = await findHold(connection, reference);
  const booking = await lockBooking(connection, holdId, tournament.id);
  if (!booking || booking.channel === 'ONLINE') throw new Refused('Only manually issued tickets can be cancelled here.');
  if (booking.status !== 'PAID') throw new Refused('This booking has no issued tickets to cancel.');
  // Taking the ticket rows first makes the gate wait, so nobody can enter while this is saved.
  await connection.execute("UPDATE tickets SET status = 'BLOCKED' WHERE hold_id = ?", [holdId]);
  const [[used]] = await connection.execute<RowDataPacket[]>(
    'SELECT 1 FROM admissions JOIN tickets ON tickets.id = ticket_id WHERE tickets.hold_id = ? LIMIT 1 FOR SHARE', [holdId],
  );
  if (used) throw new Refused('A ticket from this booking was already used at the gate. Block the remaining tickets instead.');
  await connection.execute('UPDATE payments SET active_reference = NULL WHERE hold_id = ?', [holdId]);
  await close(connection, holdId);
  await recordAudit(connection, staffId, 'sale_cancelled', { reason }, holdId);
  return { status: 200, reference };
});

async function close(connection: PoolConnection, holdId: string) {
  await connection.execute("UPDATE bookings SET status = 'CANCELLED' WHERE hold_id = ?", [holdId]);
  await connection.execute('UPDATE checkout_holds SET expires_at = UTC_TIMESTAMP(3) WHERE id = ?', [holdId]);
}

export type StaffSales = { staff: string; bookings: number; tickets: number; cashPaise: number; upiPaise: number; bankPaise: number; cancelled: number; cancelledPaise: number };

// What each person issued and collected. Cancelled sales are counted separately because their money may have been returned.
export async function salesByStaff(): Promise<StaffSales[]> {
  const paid = (method: ManualMethod) => `SUM(IF(b.status = 'PAID' AND p.method = '${method}', p.amount_paise, 0))`;
  const [rows] = await database().query<(RowDataPacket & StaffSales)[]>(`
    SELECT staff.email AS staff, SUM(b.status = 'PAID') AS bookings, SUM(IF(b.status = 'PAID', ch.quantity, 0)) AS tickets,
      ${paid('cash')} AS cashPaise, ${paid('upi')} AS upiPaise, ${paid('bank')} AS bankPaise,
      SUM(b.status = 'CANCELLED') AS cancelled, SUM(IF(b.status = 'CANCELLED', p.amount_paise, 0)) AS cancelledPaise
    FROM payments AS p JOIN staff ON staff.id = p.recorded_by JOIN bookings AS b ON b.hold_id = p.hold_id
    JOIN checkout_holds AS ch ON ch.id = p.hold_id JOIN tournaments AS t ON t.id = ch.tournament_id
    WHERE t.active_slot = 1 GROUP BY staff.id, staff.email ORDER BY staff.email
  `);
  return rows.map(({ staff, ...totals }) => ({
    staff, ...Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, Number(value)])),
  }) as StaffSales);
}
