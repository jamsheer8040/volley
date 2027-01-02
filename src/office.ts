import type { RowDataPacket } from 'mysql2/promise';
import { withCoupon } from './agents.ts';
import { recordAudit } from './audit.ts';
import { bookingToken } from './booking-keys.ts';
import { activeDays, bookedDays, type BookingStatus } from './bookings.ts';
import type { Channel } from './checkout-holds.ts';
import { database, inTransaction } from './db.ts';
import type { Category } from './inventory.ts';
import { passNames, type Pass } from './pass-names.ts';
import { reconcileOrder } from './payments.ts';
import { razorpayReady } from './razorpay.ts';
import { readTickets, type TicketSet } from './tickets.ts';

export type BookingSummary = {
  reference: string; status: BookingStatus; name: string; email: string; mobile: string; category: Category;
  type: 'daily' | 'season'; quantity: number; amountPaise: number; createdAt: string; problems: number; test: boolean; channel: Channel;
  agent: string | null; pass: Pass | null;
};
export type BookingDetail = BookingSummary & {
  paidAt: string | null; expiresAt: string; dates: string[]; timeZone: string; canCheck: boolean;
  tickets: { sequence: number; serial: number; label: string; coupon: string | null; status: 'VALID' | 'BLOCKED'; entries: { date: string; at: string; staff: string; counts: boolean }[] }[];
  payments: {
    id: string; amountPaise: number; currency: string; status: string; method: string | null; issue: string | null;
    at: string; resolvedAt: string | null; resolvedBy: string | null; note: string | null;
    recordedBy: string | null; bankReference: string | null;
  }[];
  history: { action: string; at: string; staff: string; ticket: number | null; reason: string | null }[];
};

export type BookingFilter = 'all' | 'orders' | 'problems';
export const searchLimit = 50;
const utc = (value: string) => value.replace(' ', 'T') + 'Z';
const isReference = (value: string) => /^SV[2-9A-HJKMNP-Z]{8}$/.test(value);

const summary = `
  SELECT b.hold_id AS holdId, b.gateway_order_id AS orderId, b.reference, b.amount_paise AS amountPaise,
    b.created_at AS createdAt, b.paid_at AS paidAt, b.channel, ch.expires_at AS expiresAt,
    IF(b.status = 'PENDING_PAYMENT' AND ch.expires_at <= UTC_TIMESTAMP(3), 'EXPIRED', b.status) AS status,
    cg.name, cg.email, cg.mobile, ch.category, ch.ticket_type AS type, ch.pass, ch.quantity, t.time_zone AS timeZone,
    (SELECT COUNT(*) FROM payments AS p WHERE p.hold_id = b.hold_id AND p.issue IS NOT NULL AND p.resolved_at IS NULL) AS problems,
    EXISTS (SELECT 1 FROM payments AS p WHERE p.id = b.fulfilled_payment_id AND p.method = 'test') AS test,
    (SELECT CONCAT(MIN(a.name), ': coupon ', GROUP_CONCAT(sc.coupon ORDER BY sc.coupon SEPARATOR ', ')) FROM agent_sold_coupons AS sc
      JOIN agent_books AS ab ON ab.id = sc.book_id JOIN agents AS a ON a.id = ab.agent_id WHERE sc.hold_id = b.hold_id) AS agent
  FROM bookings AS b JOIN checkout_holds AS ch ON ch.id = b.hold_id
  JOIN checkout_guests AS cg ON cg.hold_id = b.hold_id JOIN tournaments AS t ON t.id = ch.tournament_id
  WHERE t.active_slot = 1`;
type SummaryRow = RowDataPacket & Omit<BookingDetail, 'test'> & { holdId: string; orderId: string | null; test: number };

const toSummary = (row: SummaryRow): BookingSummary => ({
  reference: row.reference, status: row.status, name: row.name, email: row.email, mobile: row.mobile, category: row.category,
  type: row.type, quantity: row.quantity, amountPaise: Number(row.amountPaise), createdAt: utc(row.createdAt),
  problems: Number(row.problems), test: Boolean(row.test), channel: row.channel, agent: row.agent, pass: row.pass,
});

// Ticket issuers only see WhatsApp orders and tickets sold by staff, not online customers.
const manualOnly = "AND b.channel <> 'ONLINE'";
const ofAgent = 'AND b.hold_id IN (SELECT sc.hold_id FROM agent_sold_coupons AS sc JOIN agent_books AS ab ON ab.id = sc.book_id WHERE ab.agent_id = ?)';

// Searches a reference, ticket number with or without the secret code, name, email or mobile. No search text lists the latest bookings.
export async function findBookings(search: string, filter: BookingFilter, issuer = false, agent: number | null = null) {
  const text = search.trim();
  const conditions: string[] = [], values: (string | number)[] = agent ? [agent] : [];
  // One agent's buyers are checked against the coupon books, so show them all.
  const limit = agent ? 500 : searchLimit;
  if (text) {
    const like = (value: string) => '%' + value.replace(/[\\%_]/g, '\\$&') + '%';
    conditions.push('cg.name LIKE ?', 'cg.email LIKE ?');
    values.push(like(text), like(text));
    const reference = text.toUpperCase().match(/^([A-Z0-9]{2,10})(-\d{1,2})?$/)?.[1];
    if (reference) { conditions.push('b.reference LIKE ?'); values.push(reference + '%'); }
    // Customers type numbers with or without a country code or leading zero, so compare the last ten digits.
    const digits = text.replace(/[ ()+-]/g, '');
    if (/^[A-Z0-9]*[A-Z]\d{3,6}$/i.test(text)) { conditions.push('b.hold_id IN (SELECT hold_id FROM tickets WHERE CONCAT(serial_code, serial) = ?)'); values.push(text.toUpperCase()); }
    if (/^\d{3,6}$/.test(text)) { conditions.push('b.hold_id IN (SELECT hold_id FROM tickets WHERE serial = ?)'); values.push(text); }
    if (/^\d{4,15}$/.test(digits)) { conditions.push('cg.mobile LIKE ?'); values.push('%' + digits.slice(-10) + '%'); }
  }
  const [rows] = await database().execute<SummaryRow[]>(`
    SELECT * FROM (${summary} ${issuer ? manualOnly : ''} ${agent ? ofAgent : ''} ${conditions.length ? `AND (${conditions.join(' OR ')})` : ''}) AS found
    ${{ all: '', problems: 'WHERE problems > 0', orders: "WHERE channel = 'WHATSAPP' AND status = 'PENDING_PAYMENT'" }[filter]}
    ORDER BY channel = 'WHATSAPP' AND status = 'PENDING_PAYMENT' DESC, createdAt DESC LIMIT ${limit + 1}
  `, values);
  const [[{ problems }]] = await database().query<(RowDataPacket & { problems: number })[]>(`
    SELECT COUNT(DISTINCT p.hold_id) AS problems FROM payments AS p JOIN checkout_holds AS ch ON ch.id = p.hold_id
    JOIN tournaments AS t ON t.id = ch.tournament_id WHERE t.active_slot = 1 AND p.issue IS NOT NULL AND p.resolved_at IS NULL
  `);
  const [[{ orders }]] = await database().query<(RowDataPacket & { orders: number })[]>(
    `SELECT COUNT(*) AS orders FROM (${summary} AND b.channel = 'WHATSAPP') AS found WHERE status = 'PENDING_PAYMENT'`,
  );
  return { bookings: rows.slice(0, limit).map(toSummary), more: rows.length > limit, problems, orders };
}

async function findOne(reference: string, issuer = false) {
  if (!isReference(reference)) return undefined;
  return (await database().execute<SummaryRow[]>(`${summary} ${issuer ? manualOnly : ''} AND b.reference = ?`, [reference]))[0][0];
}

export async function readOfficeBooking(reference: string, issuer = false): Promise<BookingDetail | null> {
  const row = await findOne(reference, issuer);
  if (!row) return null;
  const rows = async (sql: string) => (await database().execute<RowDataPacket[]>(sql, [row.holdId]))[0];
  const [days, tickets, entries, payments, history] = await Promise.all([
    bookedDays(row.holdId),
    rows(`SELECT tickets.sequence, serial, CONCAT(serial_code, serial) AS label, c.name AS coupon, status FROM tickets ${withCoupon} WHERE hold_id = ? ORDER BY tickets.sequence`),
    rows(`SELECT tickets.sequence, md.local_date AS date, a.admitted_at AS at, staff.email AS staff, a.entry_scope IS NOT NULL AS counts
      FROM admissions AS a JOIN tickets ON tickets.id = a.ticket_id JOIN match_days AS md ON md.id = a.match_day_id
      JOIN staff ON staff.id = a.staff_id WHERE tickets.hold_id = ? ORDER BY a.admitted_at`),
    rows(`SELECT p.id, p.amount_paise AS amountPaise, p.currency, p.status, p.method, p.issue, p.provider_created_at AS at,
        p.resolved_at AS resolvedAt, staff.email AS resolvedBy, p.resolution_note AS note,
        receiver.email AS recordedBy, p.bank_reference AS bankReference
      FROM payments AS p LEFT JOIN staff ON staff.id = p.resolved_by LEFT JOIN staff AS receiver ON receiver.id = p.recorded_by WHERE p.hold_id = ? ORDER BY p.provider_created_at`),
    rows(`SELECT a.action, a.created_at AS at, staff.email AS staff, a.details
      FROM audit_log AS a JOIN staff ON staff.id = a.staff_id WHERE a.hold_id = ? ORDER BY a.id DESC`),
  ]);
  return {
    ...toSummary(row), paidAt: row.paidAt && utc(row.paidAt), expiresAt: utc(row.expiresAt), timeZone: row.timeZone, dates: activeDays(days).map(({ date }) => date),
    canCheck: Boolean(row.orderId) && razorpayReady(),
    tickets: tickets.map(({ sequence, serial, label, coupon, status }) => ({
      sequence, serial, label, coupon, status, entries: entries.filter((entry) => entry.sequence === sequence).map(({ date, at, staff, counts }) => ({ date, at: utc(at), staff, counts: Boolean(counts) })),
    })),
    payments: payments.map((payment) => ({
      ...payment, amountPaise: Number(payment.amountPaise), at: utc(payment.at), resolvedAt: payment.resolvedAt && utc(payment.resolvedAt),
    })) as BookingDetail['payments'],
    history: history.map(({ action, at, staff, details }) => {
      const { ticket = null, reason = null } = typeof details === 'string' ? JSON.parse(details) : details;
      return { action, at: utc(at), staff, ticket, reason };
    }),
  };
}

export type OfficeResult = { status: number; error?: string; link?: string; preview?: TicketSet };
const missing: OfficeResult = { status: 404, error: 'Booking not found.' };

// The customer's own private link. It opens the same tickets, so nothing new is created.
export async function ticketLink(staffId: number, reference: string, issuer = false): Promise<OfficeResult> {
  const booking = await findOne(reference, issuer);
  if (!booking) return missing;
  const token = bookingToken(booking.holdId);
  const set = await readTickets(token);
  return await inTransaction(async (connection) => {
    const [[{ valid }]] = await connection.execute<RowDataPacket[]>("SELECT COUNT(*) AS valid FROM tickets WHERE hold_id = ? AND status = 'VALID'", [booking.holdId]);
    if (booking.status !== 'PAID' || !valid || !set) return { status: 409, error: 'This booking has no valid tickets to send.' };
    await recordAudit(connection, staffId, 'ticket_link_opened', {}, booking.holdId);
    return { status: 200, link: `${new URL(process.env.APP_ORIGIN!).origin}/booking/${token}`, preview: set };
  });
}

export async function checkPayment(reference: string): Promise<OfficeResult> {
  const booking = await findOne(reference);
  if (!booking) return missing;
  if (!booking.orderId || !razorpayReady()) return { status: 409, error: 'This booking has no Razorpay payment to check.' };
  try {
    await reconcileOrder(booking.orderId);
    return { status: 200 };
  } catch (error) {
    console.error('Could not check payment:', (error as Error).message);
    return { status: 502, error: 'Razorpay could not be checked. Please try again.' };
  }
}

export function parseReason(value: unknown) {
  const reason = typeof value === 'string' ? value.trim() : '';
  return reason.length >= 3 && reason.length <= 500 ? reason : undefined;
}

// Blocking only stops entry. Payments, past entries and the place count stay as they are.
export async function setTicketBlocked(staffId: number, reference: string, sequence: unknown, blocked: boolean, reason: string): Promise<OfficeResult> {
  const booking = await findOne(reference);
  if (!booking) return missing;
  if (booking.status === 'CANCELLED') return { status: 409, error: 'This booking was cancelled.' };
  if (!Number.isInteger(sequence)) return { status: 404, error: 'Ticket not found.' };
  return await inTransaction(async (connection) => {
    // The gate locks the same row, so a scan sees the ticket either before or after this change.
    const [[ticket]] = await connection.execute<RowDataPacket[]>(
      'SELECT id, status FROM tickets WHERE hold_id = ? AND sequence = ? FOR UPDATE', [booking.holdId, sequence as number],
    );
    if (!ticket) return { status: 404, error: 'Ticket not found.' };
    const status = blocked ? 'BLOCKED' : 'VALID';
    if (ticket.status !== status) {
      await connection.execute('UPDATE tickets SET status = ? WHERE id = ?', [status, ticket.id]);
      await recordAudit(connection, staffId, blocked ? 'ticket_blocked' : 'ticket_unblocked', { ticket: sequence, reason }, booking.holdId);
    }
    return { status: 200 };
  });
}

// Records how the office settled a payment problem. Refunds themselves are made in Razorpay.
export async function resolvePayment(staffId: number, reference: string, paymentId: unknown, note: string): Promise<OfficeResult> {
  const booking = await findOne(reference);
  if (!booking) return missing;
  if (typeof paymentId !== 'string' || !/^[\w-]{1,40}$/.test(paymentId)) return { status: 404, error: 'Payment not found.' };
  return await inTransaction(async (connection) => {
    const [[payment]] = await connection.execute<RowDataPacket[]>(
      'SELECT issue, resolved_at AS resolvedAt FROM payments WHERE id = ? AND hold_id = ? FOR UPDATE', [paymentId, booking.holdId],
    );
    if (!payment?.issue) return { status: 404, error: 'Payment problem not found.' };
    if (payment.resolvedAt) return { status: 409, error: 'This problem is already marked as settled.' };
    await connection.execute('UPDATE payments SET resolved_at = UTC_TIMESTAMP(3), resolved_by = ?, resolution_note = ? WHERE id = ?', [staffId, note, paymentId]);
    await recordAudit(connection, staffId, 'payment_problem_settled', { payment: paymentId, reason: note }, booking.holdId);
    return { status: 200 };
  });
}

// Spreadsheets run cells that start with these characters as formulas, and customers choose their own names.
export function csvCell(value: unknown) {
  const text = String(value ?? '');
  return `"${(/^\s*[=+\-@\t\r]/.test(text) ? "'" + text : text).replaceAll('"', '""')}"`;
}

// Paid bookings, cancelled sales and payment problems. Reservations that were never paid are left out.
export async function exportBookings(staffId: number, agent: number | null = null) {
  const [rows] = await database().query<(SummaryRow & RowDataPacket)[]>(`
    SELECT s.*, p.id AS paymentId, p.method, p.bank_reference AS bankReference,
      (SELECT email FROM staff WHERE staff.id = p.recorded_by) AS issuedBy,
      (SELECT GROUP_CONCAT(md.local_date ORDER BY md.local_date SEPARATOR ' ') FROM checkout_hold_days AS hd
        JOIN match_days AS md ON md.id = hd.match_day_id WHERE hd.hold_id = s.holdId) AS days,
      (SELECT COUNT(*) FROM tickets WHERE tickets.hold_id = s.holdId AND tickets.status = 'BLOCKED') AS blocked,
      (SELECT COUNT(*) FROM admissions JOIN tickets ON tickets.id = ticket_id WHERE tickets.hold_id = s.holdId AND entry_scope IS NOT NULL) AS entries,
      (SELECT GROUP_CONCAT(issue ORDER BY provider_created_at SEPARATOR ' ') FROM payments
        WHERE payments.hold_id = s.holdId AND resolved_at IS NULL) AS openIssues
    FROM (${summary} ${agent ? ofAgent : ''} AND (b.status IN ('PAID', 'PAYMENT_EXCEPTION') OR (b.status = 'CANCELLED' AND b.paid_at IS NOT NULL))) AS s
    LEFT JOIN bookings ON bookings.hold_id = s.holdId LEFT JOIN payments AS p ON p.id = bookings.fulfilled_payment_id
    ORDER BY s.createdAt
  `, agent ? [agent] : []);
  await inTransaction((connection) => recordAudit(connection, staffId, 'bookings_exported', { rows: rows.length, ...(agent ? { agent } : {}) }));
  const local = (value: string | null, timeZone: string) => value
    ? new Date(utc(value)).toLocaleString('sv-SE', { timeZone, dateStyle: 'short', timeStyle: 'short' }) : '';
  const header = ['Reference', 'Status', 'Booked at', 'Paid at', 'Name', 'Email', 'Mobile', 'Category', 'Ticket type', 'Match days',
    'Tickets', 'Booking total (INR)', 'Sold through', 'Issued by', 'Payment ID', 'Payment method', 'Bank reference', 'Open payment problems', 'Blocked tickets', 'Entries', 'Test booking', 'Agent and coupons'];
  const lines = rows.map((row) => [row.reference, row.status, local(row.createdAt, row.timeZone), local(row.paidAt, row.timeZone), row.name, row.email,
    row.mobile, row.category, row.pass ? passNames[row.pass] : row.type, row.days, row.quantity, (Number(row.amountPaise) / 100).toFixed(2), row.channel, row.issuedBy, row.paymentId, row.method, row.bankReference, row.openIssues,
    row.blocked, row.entries, row.test ? 'YES' : 'NO', row.agent]);
  // The first character tells Excel the file is UTF-8, so Malayalam names open correctly.
  return '﻿' + [header, ...lines].map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
