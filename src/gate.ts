import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { withCoupon } from './agents.ts';
import { allowAttempt, attemptsUsed } from './attempt-limit.ts';
import { recordAudit } from './audit.ts';
import { database, inTransaction } from './db.ts';
import type { Category } from './inventory.ts';
import type { Pass } from './pass-names.ts';
import { localDate } from './schedule.ts';
import { testPaymentsEnabled } from './test-payments.ts';
import { codeHash, qrHash } from './ticket-keys.ts';

export type ScanResult = 'ALLOWED' | 'ALREADY_USED' | 'WRONG_GATE' | 'WRONG_DAY' | 'EXPIRED' | 'INVALID' | 'BLOCKED' | 'MANUAL_DISABLED' | 'TOO_MANY_CODES' | 'EVENT_DISABLED';
export type Scan = {
  result: ScanResult; category?: string; type?: 'daily' | 'season'; number?: string; serial?: number; label?: string; coupon?: string | null;
  // Only for the free passes from the committee.
  pass?: Pass;
  // The person who booked. Others may hold the rest of the booking's tickets.
  name?: string; mobile?: string;
  admittedAt?: string; nextDate?: string; today: string;
};
export type ScanRequest = { staffId: number; method: 'QR' | 'CODE'; value: string; requestId: string;
  // The ticket types that enter at this phone's gate. Every type is accepted without it.
  gate?: Category[];
};

const wrongCodeLimit = 20;
const utc = (value: string) => value.replace(' ', 'T') + 'Z';

type Tournament = RowDataPacket & { id: number; timeZone: string; manualCode: number };
type TicketRow = RowDataPacket & {
  id: string; holdId: string; status: 'VALID' | 'BLOCKED'; bookingStatus: string; method: string | null; number: string; serial: number; label: string; coupon: string | null;
  category: Category; type: 'daily' | 'season'; pass: Pass | null; tournamentId: number; kind: string; name: string; mobile: string;
};

export async function activeGate() {
  const [[tournament]] = await database().query<Tournament[]>(
    'SELECT id, time_zone AS timeZone, manual_code_enabled AS manualCode FROM tournaments WHERE active_slot = 1',
  );
  if (!tournament) return null;
  // The server's clock decides the match day, never the phone.
  const today = localDate(new Date(), tournament.timeZone);
  return { id: tournament.id, manualCode: Boolean(tournament.manualCode), timeZone: tournament.timeZone, today };
}

export async function scanTicket(request: ScanRequest): Promise<Scan> {
  const gate = await activeGate();
  if (!gate) return { result: 'INVALID', today: '' };
  const { today } = gate;
  if (request.method === 'CODE') {
    if (!gate.manualCode) return await logged(request, { result: 'MANUAL_DISABLED', today });
    if (await attemptsUsed('code:' + request.staffId) >= wrongCodeLimit) return await logged(request, { result: 'TOO_MANY_CODES', today });
  }

  const connection = await database().getConnection();
  let scan: Scan, ticketId: string | undefined;
  try {
    await connection.beginTransaction();
    // Locking the ticket makes a second phone wait here until the first scan is saved.
    const [[found]] = await connection.execute<RowDataPacket[]>(
      `SELECT id FROM tickets WHERE ${request.method === 'QR' ? 'qr_hash' : 'code_hash'} = ? FOR UPDATE`,
      [request.method === 'QR' ? qrHash(request.value) : codeHash(request.value)],
    );
    ticketId = found?.id;
    scan = ticketId ? await redeem(connection, ticketId, gate, request) : { result: 'INVALID', today };
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  if (request.method === 'CODE' && !ticketId) await allowAttempt('code:' + request.staffId, wrongCodeLimit);
  return await logged(request, scan, ticketId);
}

async function redeem(connection: PoolConnection, ticketId: string, gate: { id: number; today: string }, request: ScanRequest): Promise<Scan> {
  const { today } = gate;
  const [[ticket]] = await connection.execute<TicketRow[]>(`
    SELECT tickets.id, tickets.hold_id AS holdId, tickets.status, tickets.serial, CONCAT(tickets.serial_code, tickets.serial) AS label, c.name AS coupon, b.status AS bookingStatus, payments.method,
      CONCAT(b.reference, '-', LPAD(tickets.sequence, 2, '0')) AS number,
      ch.category, ch.ticket_type AS type, ch.pass, ch.tournament_id AS tournamentId, t.kind, cg.name, cg.mobile
    FROM tickets JOIN bookings AS b ON b.hold_id = tickets.hold_id JOIN checkout_holds AS ch ON ch.id = b.hold_id
    JOIN checkout_guests AS cg ON cg.hold_id = b.hold_id JOIN tournaments AS t ON t.id = ch.tournament_id
    LEFT JOIN payments ON payments.id = b.fulfilled_payment_id ${withCoupon} WHERE tickets.id = ?
  `, [ticketId]);
  if (ticket.tournamentId !== gate.id && ticket.kind === 'TEST') return { result: 'EVENT_DISABLED', today };
  if (!['PAID', 'CANCELLED'].includes(ticket.bookingStatus) || ticket.tournamentId !== gate.id || (ticket.method === 'test' && !testPaymentsEnabled())) {
    return { result: 'INVALID', today };
  }
  const about = { category: ticket.category, type: ticket.type, number: ticket.number, serial: ticket.serial, label: ticket.label, coupon: ticket.coupon, ...(ticket.pass && { pass: ticket.pass }), name: ticket.name, mobile: ticket.mobile, today };
  if (ticket.status === 'BLOCKED' || ticket.bookingStatus === 'CANCELLED') return { result: 'BLOCKED', ...about };

  const [days] = await connection.execute<(RowDataPacket & { id: number; date: string; status: string })[]>(`
    SELECT md.id, md.local_date AS date, md.status FROM checkout_hold_days AS chd JOIN match_days AS md ON md.id = chd.match_day_id
    WHERE chd.hold_id = ? ORDER BY md.local_date
  `, [ticket.holdId]);
  const [used] = await connection.execute<(RowDataPacket & { scope: number; requestId: string; admittedAt: string })[]>(
    'SELECT entry_scope AS scope, request_id AS requestId, admitted_at AS admittedAt FROM admissions WHERE ticket_id = ?', [ticketId],
  );
  // The phone repeats a request when the reply was lost. That entry was already approved.
  const repeated = used.find(({ requestId }) => requestId === request.requestId);
  if (repeated) return { result: 'ALLOWED', ...about, admittedAt: utc(repeated.admittedAt) };

  const day = days.find(({ date, status }) => date === today && status === 'PUBLISHED');
  // 0 means one entry in all. A COMPLIMENTARY PASS is for any day, but for one day only.
  const scope = ticket.type === 'daily' || ticket.pass === 'VIP' ? 0 : day?.id;
  const earlier = used.find((entry) => entry.scope === scope);
  if (earlier) return { result: 'ALREADY_USED', ...about, admittedAt: utc(earlier.admittedAt) };
  if (!day || scope === undefined) {
    const next = days.find(({ date, status }) => date > today && status === 'PUBLISHED');
    if (next) return { result: 'WRONG_DAY', ...about, nextDate: next.date };
    return { result: days.at(-1)!.date < today ? 'EXPIRED' : 'WRONG_DAY', ...about };
  }
  // Nothing is saved here, so the ticket still works at its own gate.
  if (request.gate && !request.gate.includes(ticket.category)) return { result: 'WRONG_GATE', ...about };
  await connection.execute(`
    INSERT INTO admissions (ticket_id, match_day_id, entry_scope, staff_id, method, request_id, admitted_at)
    VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))
  `, [ticketId, day.id, scope, request.staffId, request.method, request.requestId]);
  return { result: 'ALLOWED', ...about };
}

// Records what happened, never the scanned code itself.
async function logged(request: ScanRequest, scan: Scan, ticketId?: string) {
  try {
    await database().execute(
      'INSERT INTO scan_attempts (staff_id, ticket_id, method, result, scanned_at) VALUES (?, ?, ?, ?, UTC_TIMESTAMP(3))',
      [request.staffId, ticketId ?? null, request.method, scan.result],
    );
  } catch (error) {
    // The entry is already saved, so a history problem must not turn it into an error at the gate.
    console.error('Could not record the scan:', (error as Error).message);
  }
  return scan;
}

export async function gateSummary(staffId: number) {
  const gate = await activeGate();
  if (!gate) return null;
  const [[day]] = await database().execute<(RowDataPacket & { entries: number })[]>(`
    SELECT (SELECT COUNT(*) FROM admissions WHERE match_day_id = match_days.id AND entry_scope IS NOT NULL) AS entries
    FROM match_days WHERE tournament_id = ? AND local_date = ? AND status = 'PUBLISHED'
  `, [gate.id, gate.today]);
  const [recent] = await database().execute<(RowDataPacket & { result: ScanResult; number: string | null; category: string | null; at: string })[]>(`
    SELECT sa.result, CONCAT(b.reference, '-', LPAD(t.sequence, 2, '0')) AS number, ch.category, sa.scanned_at AS at
    FROM scan_attempts AS sa LEFT JOIN tickets AS t ON t.id = sa.ticket_id
    LEFT JOIN bookings AS b ON b.hold_id = t.hold_id LEFT JOIN checkout_holds AS ch ON ch.id = t.hold_id
    WHERE sa.staff_id = ? ORDER BY sa.id DESC LIMIT 10
  `, [staffId]);
  return {
    today: gate.today, timeZone: gate.timeZone, manualCode: gate.manualCode, matchDay: Boolean(day), entries: day?.entries ?? 0,
    recent: recent.map((row) => ({ ...row, at: utc(row.at) })),
  };
}

export async function setManualCode(staffId: number, enabled: boolean) {
  return await inTransaction(async (connection) => {
    const [[tournament]] = await connection.query<Tournament[]>(
      'SELECT id, manual_code_enabled AS manualCode FROM tournaments WHERE active_slot = 1 FOR UPDATE',
    );
    if (tournament && Boolean(tournament.manualCode) !== enabled) {
      await connection.execute('UPDATE tournaments SET manual_code_enabled = ? WHERE id = ?', [enabled, tournament.id]);
      await recordAudit(connection, staffId, 'manual_code_changed', { tournamentId: tournament.id, enabled });
    }
    return Boolean(tournament);
  });
}
