import { randomUUID } from 'node:crypto';
import type { PoolConnection, ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { tokenHash } from './booking-keys.ts';
import { claimedQuantity, database, withActiveTournamentLock, type EventChoice } from './db.ts';
import { createOrder, orderPayments, type GatewayPayment } from './razorpay.ts';
import { eligibleSeasonDates, type AdmissionDay } from './schedule.ts';
import { codeHash, qrHash, ticketCode, ticketQrToken } from './ticket-keys.ts';

type Issue = 'AMOUNT_MISMATCH' | 'SOLD_OUT' | 'DATE_PASSED' | 'EXTRA_CHARGE';
type PayableRow = RowDataPacket & {
  holdId: string; orderId: string | null; status: string; amountPaise: number; currency: string;
  reference: string; secondsLeft: number; name: string; email: string; mobile: string;
};

// Leave time for the customer to finish before the reservation ends.
const minimumSeconds = 60;

export async function startPayment(token: string) {
  const find = async () => (await database().execute<PayableRow[]>(`
    SELECT b.hold_id AS holdId, b.gateway_order_id AS orderId, b.status, b.amount_paise AS amountPaise, b.currency,
      b.reference, TIMESTAMPDIFF(SECOND, UTC_TIMESTAMP(3), ch.expires_at) AS secondsLeft, cg.name, cg.email, cg.mobile
    FROM bookings AS b JOIN checkout_holds AS ch ON ch.id = b.hold_id JOIN checkout_guests AS cg ON cg.hold_id = b.hold_id
      JOIN tournaments AS t ON t.id = ch.tournament_id
    WHERE b.access_hash = ? AND b.channel = 'ONLINE' AND t.active_slot = 1
  `, [tokenHash(token)]))[0][0];
  let booking = await find();
  if (!booking) return { status: 404, error: 'Booking not found.' };
  if (booking.status !== 'PENDING_PAYMENT') return { status: 409, error: 'This booking cannot be paid again.' };
  if (booking.secondsLeft < minimumSeconds) return { status: 409, error: 'This reservation is ending. Please make a new booking.' };
  if (!booking.orderId) {
    // Two open tabs may both create an order. Only the first one saved is ever shown to the customer.
    const orderId = await createOrder(Number(booking.amountPaise), booking.currency, `${booking.reference}-${randomUUID().slice(0, 8)}`);
    await database().execute('UPDATE bookings SET gateway_order_id = ? WHERE hold_id = ? AND gateway_order_id IS NULL', [orderId, booking.holdId]);
    booking = await find();
  }
  return {
    status: 200, order: {
      key: process.env.RAZORPAY_KEY_ID!, orderId: booking.orderId!, amount: Number(booking.amountPaise), currency: booking.currency,
      reference: booking.reference, timeout: Math.max(30, booking.secondsLeft - 15),
      name: booking.name, email: booking.email, mobile: booking.mobile,
    },
  };
}

// Razorpay's own record decides the outcome. Webhooks and browser messages only prompt this check.
export async function reconcileOrder(orderId: string) {
  const [[booking]] = await database().execute<RowDataPacket[]>(`
    SELECT b.hold_id, ch.tournament_id FROM bookings AS b JOIN checkout_holds AS ch ON ch.id = b.hold_id WHERE b.gateway_order_id = ?
  `, [orderId]);
  if (!booking) return false;
  // The booking's own event, so a payment still lands while a test event is on the website.
  await applyPayments(booking.hold_id, await orderPayments(orderId), booking.tournament_id);
  return true;
}

type LockedBooking = RowDataPacket & {
  channel: 'ONLINE' | 'WHATSAPP' | 'OFFICE';
  status: string; amountPaise: number; currency: string; fulfilledPaymentId: string | null;
  quantity: number; category: string; holdActive: number; currentUtc: string;
};

export async function lockBooking(connection: PoolConnection, holdId: string, tournamentId: number) {
  const [[booking]] = await connection.execute<LockedBooking[]>(`
    SELECT b.status, b.channel, b.amount_paise AS amountPaise, b.currency, b.fulfilled_payment_id AS fulfilledPaymentId,
      ch.quantity, ch.category, ch.expires_at > UTC_TIMESTAMP(3) AS holdActive, UTC_TIMESTAMP(3) AS currentUtc
    FROM bookings AS b JOIN checkout_holds AS ch ON ch.id = b.hold_id
    WHERE b.hold_id = ? AND ch.tournament_id = ? FOR UPDATE
  `, [holdId, tournamentId]);
  return booking as LockedBooking | undefined;
}

export async function applyPayments(holdId: string, payments: readonly GatewayPayment[], event: EventChoice = 'live') {
  const done = await withActiveTournamentLock(async (connection, tournament) => {
    const booking = await lockBooking(connection, holdId, tournament.id);
    if (!booking) return false;
    let { status, fulfilledPaymentId } = booking;

    for (const payment of [...payments].sort((a, b) => a.created_at - b.created_at)) {
      // Checks can finish out of order, so a captured payment never goes back to an earlier state.
      await connection.execute(`
        INSERT INTO payments (id, hold_id, amount_paise, currency, status, method, provider_created_at, recorded_at)
        VALUES (?, ?, ?, ?, ?, ?, TIMESTAMP('1970-01-01') + INTERVAL ? SECOND, UTC_TIMESTAMP(3))
        ON DUPLICATE KEY UPDATE
          status = IF(status = 'refunded' OR (status = 'captured' AND ? <> 'refunded'), status, ?), method = ?
      `, [payment.id, holdId, payment.amount, payment.currency, payment.status, payment.method ?? null, payment.created_at,
        payment.status, payment.status, payment.method ?? null]);
      if (payment.status !== 'captured' || payment.id === fulfilledPaymentId) continue;
      const [[saved]] = await connection.execute<(RowDataPacket & { issue: Issue | null })[]>('SELECT issue FROM payments WHERE id = ?', [payment.id]);
      if (saved.issue) continue;

      let issue: Issue | null = status !== 'PENDING_PAYMENT' ? 'EXTRA_CHARGE'
        : payment.amount !== Number(booking.amountPaise) || payment.currency !== booking.currency ? 'AMOUNT_MISMATCH'
        : booking.holdActive ? null : await lateIssue(connection, holdId, booking, tournament.timeZone);
      if (issue) {
        await connection.execute('UPDATE payments SET issue = ? WHERE id = ?', [issue, payment.id]);
        if (status === 'PENDING_PAYMENT') {
          status = 'PAYMENT_EXCEPTION';
          await connection.execute('UPDATE bookings SET status = ? WHERE hold_id = ?', [status, holdId]);
        }
        continue;
      }
      status = 'PAID';
      fulfilledPaymentId = payment.id;
      await connection.execute(
        'UPDATE bookings SET status = ?, paid_at = UTC_TIMESTAMP(3), fulfilled_payment_id = ? WHERE hold_id = ?', [status, payment.id, holdId],
      );
      for (let sequence = 1; sequence <= booking.quantity; sequence++) await issueTicket(connection, tournament.id, holdId, sequence);
    }
    return true;
  }, event);
  if (done === false) throw new Error('The booking is not part of this event.');
  // A test event that was switched off takes no more payments. Razorpay is told the notice arrived, so it stops resending.
  if (done === undefined) console.warn('Payment for a switched-off test event was not recorded:', holdId);
}

// The reservation ended before the payment arrived, so its places must still be free.
export async function lateIssue(connection: PoolConnection, holdId: string, booking: LockedBooking, timeZone: string): Promise<Issue | null> {
  const [days] = await connection.execute<(RowDataPacket & AdmissionDay & { free: number })[]>(`
    SELECT md.local_date AS date, md.gate_close AS gateClose, md.status,
      CAST(i.capacity AS SIGNED) - CAST(i.printed_reserved AS SIGNED) - CAST(${claimedQuantity('i.match_day_id', 'i.category')} AS SIGNED) AS free
    FROM checkout_hold_days AS chd JOIN match_days AS md ON md.id = chd.match_day_id
    JOIN match_day_inventory AS i ON i.match_day_id = md.id AND i.category = ?
    WHERE chd.hold_id = ?
  `, [booking.category, holdId]);
  const now = new Date(booking.currentUtc.replace(' ', 'T') + 'Z');
  if (!days.length || eligibleSeasonDates(days, now, timeZone).length !== days.length) return 'DATE_PASSED';
  return days.every(({ free }) => Number(free) >= booking.quantity) ? null : 'SOLD_OUT';
}

// The event has no numbers left to give. The admin decides whether to add more.
export class NumbersUsed extends Error {}

// Runs while the event is locked, so two sales never get the same serial number.
export async function issueTicket(connection: PoolConnection, tournamentId: number, holdId: string, sequence: number) {
  const [{ insertId: serial }] = await connection.execute<ResultSetHeader>(
    'UPDATE tournaments SET next_serial = LAST_INSERT_ID(next_serial) + 1 WHERE id = ?', [tournamentId],
  );
  const [[event]] = await connection.execute<(RowDataPacket & { code: string; last: number | null })[]>('SELECT serial_code AS code, serial_last AS last FROM tournaments WHERE id = ?', [tournamentId]);
  if (event.last && serial > event.last) throw new NumbersUsed(`All ticket numbers up to ${event.last} are used. An admin can raise the last number in Tournament setup.`);
  const id = randomUUID();
  for (let attempt = 0; attempt < 10; attempt++) {
    const code = codeHash(ticketCode(id, attempt));
    const [[taken]] = await connection.execute<RowDataPacket[]>('SELECT 1 FROM tickets WHERE code_hash = ?', [code]);
    if (taken) continue;
    await connection.execute(`
      INSERT INTO tickets (id, tournament_id, serial_code, serial, hold_id, sequence, qr_hash, code_attempt, code_hash, issued_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))
    `, [id, tournamentId, event.code, serial, holdId, sequence, qrHash(ticketQrToken(id)), attempt, code]);
    return;
  }
  throw new Error('Could not create a unique ticket code.');
}

// Find payments whose webhook never arrived. Three days covers Razorpay's longest capture delay used here.
export async function reconcilePending() {
  const [rows] = await database().query<(RowDataPacket & { orderId: string })[]>(`
    SELECT gateway_order_id AS orderId FROM bookings
    WHERE status = 'PENDING_PAYMENT' AND gateway_order_id IS NOT NULL AND created_at > UTC_TIMESTAMP() - INTERVAL 3 DAY
    ORDER BY created_at
  `);
  let failed = 0;
  for (const { orderId } of rows) {
    try { await reconcileOrder(orderId); } catch (error) { failed++; console.error('Could not check', orderId, (error as Error).message); }
  }
  return { checked: rows.length, failed };
}
