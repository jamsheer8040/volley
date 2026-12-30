import { randomUUID } from 'node:crypto';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { recordAudit } from './audit.ts';
import { placeHold, type HoldRequest } from './checkout-holds.ts';
import { database, withActiveTournamentLock, type ActiveTournament } from './db.ts';
import { couponCategory } from './coupons.ts';
import type { GuestCheckout } from './guest-checkout.ts';
import { issueTicket, lateIssue, lockBooking, NumbersUsed } from './payments.ts';

export type ManualMethod = 'cash' | 'upi' | 'bank';
export type ManualPayment = { method: ManualMethod; reference: string | null; amountPaise: number };
const methodNames: Record<ManualMethod, string> = { cash: 'Cash', upi: 'UPI', bank: 'Bank transfer' };
export type CouponSale = { id: string; bookId: number; coupons: number[] };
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
    if (error instanceof NumbersUsed) return { status: 409, error: error.message };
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

async function settle(connection: PoolConnection, tournament: ActiveTournament, holdId: string, staffId: number, payment: ManualPayment, reason?: string, agentId?: number) {
  const booking = await lockBooking(connection, holdId, tournament.id);
  if (!booking || booking.channel === 'ONLINE') throw new Refused('Order not found.', 404);
  if (booking.status !== 'PENDING_PAYMENT') {
    throw new Refused(booking.status === 'PAID' ? 'Tickets were already issued for this order.' : 'This order was cancelled.');
  }
  if (payment.amountPaise !== Number(booking.amountPaise)) throw new Refused(`The amount received must be exactly ₹${Number(booking.amountPaise) / 100}.`);
  let activeReference = payment.reference;
  if (payment.reference) {
    const [used] = await connection.execute<RowDataPacket[]>(`
      SELECT b.reference, (SELECT MIN(ab.agent_id) FROM agent_sold_coupons AS sc JOIN agent_books AS ab ON ab.id = sc.book_id WHERE sc.hold_id = b.hold_id) AS agentId
      FROM payments AS p JOIN bookings AS b ON b.hold_id = p.hold_id WHERE p.active_reference = ? OR (p.bank_reference = ? AND b.status = 'PAID')
    `, [payment.reference, payment.reference]);
    // An agent can pay for several buyers in one transfer. Nobody else can use that number again.
    const other = used.find((earlier) => !agentId || earlier.agentId !== agentId);
    if (other) throw new Refused(`This payment reference was already used for booking ${other.reference}.`);
    if (used.length) activeReference = null;
  }
  if (!booking.holdActive) {
    const issue = await lateIssue(connection, holdId, booking, tournament.timeZone);
    if (issue) throw new Refused(issue === 'SOLD_OUT' ? 'This order expired and there are not enough places left.' : 'This order expired and a match day on it is no longer on sale.');
  }
  const id = 'manual_' + randomUUID().replaceAll('-', '');
  await connection.execute(`
    INSERT INTO payments (id, hold_id, amount_paise, currency, status, method, provider_created_at, recorded_at, recorded_by, bank_reference, active_reference)
    VALUES (?, ?, ?, ?, 'captured', ?, UTC_TIMESTAMP(), UTC_TIMESTAMP(3), ?, ?, ?)
  `, [id, holdId, payment.amountPaise, booking.currency, payment.method, staffId, payment.reference, activeReference]);
  await connection.execute("UPDATE bookings SET status = 'PAID', paid_at = UTC_TIMESTAMP(3), fulfilled_payment_id = ? WHERE hold_id = ?", [id, holdId]);
  for (let sequence = 1; sequence <= booking.quantity; sequence++) await issueTicket(connection, tournament.id, holdId, sequence);
  await recordAudit(connection, staffId, 'tickets_issued', { payment: id, method: payment.method, ...(reason ? { reason } : {}) }, holdId);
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

// A lost reply makes the form send the same sale again.
async function savedSale(connection: PoolConnection, id: string, staffId: number): Promise<SaleResult | undefined> {
  const [[earlier]] = await connection.execute<RowDataPacket[]>(`
    SELECT b.reference, b.channel, p.recorded_by AS staffId FROM bookings AS b LEFT JOIN payments AS p ON p.id = b.fulfilled_payment_id WHERE b.hold_id = ?
  `, [id]);
  if (!earlier) return undefined;
  if (earlier.channel === 'OFFICE' && earlier.staffId === staffId) return { status: 200, reference: earlier.reference };
  throw new Refused('This sale was already saved.');
}

// The customer paid the organizer directly, so the booking, payment and tickets are made together.
export const sellTickets = (staffId: number, request: HoldRequest, guest: GuestCheckout, payment: ManualPayment) => sale(async (connection, tournament) => {
  const earlier = await savedSale(connection, request.id, staffId);
  if (earlier) return earlier;
  if (!tournament.directSales) throw new Refused('Selling by us is off. An admin can turn it on in Tournament setup.');
  const placed = await placeHold(connection, tournament, request, guest, 'OFFICE');
  if (!('hold' in placed) || !placed.hold) throw new Refused(('error' in placed && placed.error) || 'The tickets could not be reserved.', placed.status);
  await settle(connection, tournament, request.id, staffId, payment);
  return { status: 201, reference: placed.hold.reference };
});

export function parseCouponSale(body: Record<string, unknown>): CouponSale | undefined {
  const { id, bookId, coupons } = body;
  const whole = (value: unknown) => typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
  return typeof id === 'string' && /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id) && whole(bookId)
    && Array.isArray(coupons) && coupons.length > 0 && coupons.length <= 50 && coupons.every(whole) && new Set(coupons).size === coupons.length
    ? { id, bookId: bookId as number, coupons: [...coupons].sort((a, b) => a - b) } : undefined;
}

// A season ticket covers only the days that are published when it is issued, so a missing day would turn people away later.
// A day that was moved or cancelled is not missing.
async function missingDays(connection: PoolConnection, tournamentId: number) {
  const [[event]] = await connection.execute<RowDataPacket[]>('SELECT kind, start_date AS first, end_date AS last FROM tournaments WHERE id = ?', [tournamentId]);
  if (event.kind === 'TEST') throw new Refused('A test event is live. Agent tickets can be issued only for the real event.');
  const [days] = await connection.execute<RowDataPacket[]>("SELECT local_date AS date, previous_date AS previous FROM match_days WHERE tournament_id = ? AND status <> 'DRAFT'", [tournamentId]);
  const known = new Set(days.flatMap(({ date, previous }) => [date, previous]));
  const missing: string[] = [];
  for (const day = new Date(event.first + 'T00:00:00Z'); day.toISOString().slice(0, 10) <= event.last; day.setUTCDate(day.getUTCDate() + 1)) {
    if (!known.has(day.toISOString().slice(0, 10))) missing.push(day.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }));
  }
  return missing;
}

// Season tickets for paper coupons that an agent sold. One coupon gives one ticket, and only when its money was received.
// The coupon counts as sold and the money as received from the agent, so the agent owes nothing for it.
export const sellFromCoupons = (staffId: number, { id, bookId, coupons }: CouponSale, guest: GuestCheckout, payment: ManualPayment) => sale(async (connection, tournament) => {
  const earlier = await savedSale(connection, id, staffId);
  if (earlier) return earlier;
  const missing = await missingDays(connection, tournament.id);
  if (missing.length) throw new Refused(`Publish every match day before issuing season tickets. Missing: ${missing.join(', ')}.`);

  // The Agents page locks the same row, so a coupon cannot change while its ticket is made.
  const [[book]] = await connection.execute<RowDataPacket[]>(`
    SELECT b.number, b.price_paise AS pricePaise, b.first_coupon AS first, b.last_coupon AS last, a.id AS agentId, a.name AS agent
    FROM agent_books AS b JOIN agents AS a ON a.id = b.agent_id WHERE b.id = ? FOR UPDATE
  `, [bookId]);
  if (!book) throw new Refused('This book is no longer in the list. Refresh the page.', 404);
  const category = couponCategory(book.pricePaise);
  if (!category) throw new Refused('This coupon price has no seat category.');
  const wrong = coupons.find((coupon) => coupon < book.first || coupon > book.last);
  if (wrong) throw new Refused(`Coupon ${wrong} is not in this book.`);
  const [[used]] = await connection.query<RowDataPacket[]>(`
    SELECT s.coupon, b.reference FROM agent_sold_coupons AS s JOIN bookings AS b ON b.hold_id = s.hold_id WHERE s.book_id = ? AND s.coupon IN (?) ORDER BY s.coupon LIMIT 1
  `, [bookId, coupons]);
  if (used) throw new Refused(`Coupon ${used.coupon} already has a QR ticket, booking ${used.reference}.`);

  const placed = await placeHold(connection, tournament, { id, type: 'season', date: null, category, quantity: coupons.length }, guest, 'OFFICE', book.pricePaise);
  if (!('hold' in placed) || !placed.hold) throw new Refused(('error' in placed && placed.error) || 'The tickets could not be reserved.', placed.status);
  await settle(connection, tournament, id, staffId, payment,
    `Agent ${book.agent}, ₹${book.pricePaise / 100} Book ${book.number}, ${coupons.length === 1 ? 'coupon' : 'coupons'} ${coupons.join(', ')}`, book.agentId);
  await connection.query('INSERT INTO agent_sold_coupons (book_id, coupon, hold_id) VALUES ? AS new ON DUPLICATE KEY UPDATE hold_id = new.hold_id', [coupons.map((coupon) => [bookId, coupon, id])]);
  await connection.execute(`
    INSERT INTO agent_payments (id, agent_id, amount_paise, note, staff_id, received_at, hold_id) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3), ?)
  `, [randomUUID(), book.agentId, payment.amountPaise, [methodNames[payment.method], payment.reference].filter(Boolean).join(' '), staffId, id]);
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
  // The agent's coupons count as unsold again, so the agent no longer owes for them.
  await connection.execute('DELETE FROM agent_payments WHERE hold_id = ?', [holdId]);
  await connection.execute('DELETE FROM agent_sold_coupons WHERE hold_id = ?', [holdId]);
  await close(connection, holdId);
  await recordAudit(connection, staffId, 'sale_cancelled', { reason }, holdId);
  return { status: 200, reference };
});

async function close(connection: PoolConnection, holdId: string) {
  await connection.execute("UPDATE bookings SET status = 'CANCELLED' WHERE hold_id = ?", [holdId]);
  await connection.execute('UPDATE checkout_holds SET expires_at = UTC_TIMESTAMP(3) WHERE id = ?', [holdId]);
}

export async function directSalesOn() {
  const [[event]] = await database().query<RowDataPacket[]>('SELECT direct_sales AS directSales FROM tournaments WHERE active_slot = 1');
  return Boolean(event?.directSales);
}

// "agentPaise" is for older tickets that were issued before the agent paid.
export type StaffSales = { staff: string; bookings: number; tickets: number; cashPaise: number; upiPaise: number; bankPaise: number; agentPaise: number; cancelled: number; cancelledPaise: number };

// What each person issued and collected. Cancelled sales are counted separately because their money may have been returned.
export async function salesByStaff(): Promise<StaffSales[]> {
  const paid = (method: ManualMethod | 'agent') => `SUM(IF(b.status = 'PAID' AND p.method = '${method}', p.amount_paise, 0))`;
  const [rows] = await database().query<(RowDataPacket & StaffSales)[]>(`
    SELECT staff.email AS staff, SUM(b.status = 'PAID') AS bookings, SUM(IF(b.status = 'PAID', ch.quantity, 0)) AS tickets,
      ${paid('cash')} AS cashPaise, ${paid('upi')} AS upiPaise, ${paid('bank')} AS bankPaise, ${paid('agent')} AS agentPaise,
      SUM(b.status = 'CANCELLED') AS cancelled, SUM(IF(b.status = 'CANCELLED', p.amount_paise, 0)) AS cancelledPaise
    FROM payments AS p JOIN staff ON staff.id = p.recorded_by JOIN bookings AS b ON b.hold_id = p.hold_id
    JOIN checkout_holds AS ch ON ch.id = p.hold_id JOIN tournaments AS t ON t.id = ch.tournament_id
    WHERE t.active_slot = 1 GROUP BY staff.id, staff.email ORDER BY staff.email
  `);
  return rows.map(({ staff, ...totals }) => ({
    staff, ...Object.fromEntries(Object.entries(totals).map(([key, value]) => [key, Number(value)])),
  }) as StaffSales);
}
