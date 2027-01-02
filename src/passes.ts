import { randomUUID } from 'node:crypto';
import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { recordAudit } from './audit.ts';
import { bookingToken, newReference, tokenHash } from './booking-keys.ts';
import { database, withActiveTournamentLock } from './db.ts';
import { parseGuestCheckout } from './guest-checkout.ts';
import { guestGates, isPass, passGates, passNames, type GuestGate, type Pass } from './pass-names.ts';
import { eligibleSeasonDates, type AdmissionDay } from './schedule.ts';
import { codeHash, qrHash, ticketCode, ticketQrToken } from './ticket-keys.ts';

// Free passes have their own way in here, so that giving them can never change how agent coupons or other tickets are sold.
// Their numbers start from 2001 behind the same secret code, because the 3-digit numbers are kept for sold tickets.
// Their seats are counted apart too: claimedQuantity in db.ts leaves passes out.
const firstNumber = 2001, lastNumber = 2999;
export const passLimit = 20;

export type GateSeats = Record<GuestGate, number>;
export type GivenPass = { serial: number; label: string; pass: Pass; gate: GuestGate; name: string; mobile: string; reference: string; blocked: boolean; used: string[]; staff: string | null };
export type PassOffice = { seats: GateSeats; taken: GateSeats; given: GivenPass[] };
type Result = { status: number; error?: string; reference?: string };
type Guest = { name: string; mobile: string; email: string; policyVersion: string };
export type PassRequest = { id: string; pass: Pass; gate: GuestGate; quantity: number; guest: Guest };

// A guest may come on any day, so every pass keeps its seat for the whole event.
const seatCounts = `SELECT t.guest_gallery AS gallery, t.guest_chair AS chair, ${guestGates.map((gate) => `(
  SELECT COALESCE(SUM(ch.quantity), 0) FROM checkout_holds AS ch JOIN bookings AS b ON b.hold_id = ch.id
  WHERE ch.tournament_id = t.id AND ch.pass IS NOT NULL AND ch.category = '${gate}' AND b.status = 'PAID') AS taken${gate}`)} FROM tournaments AS t WHERE `;
type SeatRow = RowDataPacket & { gallery: number; chair: number; takenGallery: string; takenChair: string };
const toSeats = (row: SeatRow | undefined): Pick<PassOffice, 'seats' | 'taken'> => ({
  seats: { Gallery: row?.gallery ?? 0, Chair: row?.chair ?? 0 }, taken: { Gallery: Number(row?.takenGallery ?? 0), Chair: Number(row?.takenChair ?? 0) },
});

export async function readPasses(): Promise<PassOffice> {
  const [[seats]] = await database().query<SeatRow[]>(seatCounts + 't.active_slot = 1');
  const [rows] = await database().query<(RowDataPacket & Omit<GivenPass, 'used'> & { used: string | null })[]>(`
    SELECT tickets.serial, CONCAT(tickets.serial_code, tickets.serial) AS label, ch.pass, ch.category AS gate, cg.name, cg.mobile, b.reference, tickets.status = 'BLOCKED' AS blocked,
      (SELECT GROUP_CONCAT(md.local_date ORDER BY md.local_date) FROM admissions AS a JOIN match_days AS md ON md.id = a.match_day_id WHERE a.ticket_id = tickets.id AND a.entry_scope IS NOT NULL) AS used,
      (SELECT MIN(staff.email) FROM audit_log AS l JOIN staff ON staff.id = l.staff_id WHERE l.hold_id = b.hold_id AND l.action = 'pass_given') AS staff
    FROM tickets JOIN bookings AS b ON b.hold_id = tickets.hold_id JOIN checkout_holds AS ch ON ch.id = b.hold_id
    JOIN checkout_guests AS cg ON cg.hold_id = b.hold_id JOIN tournaments AS t ON t.id = tickets.tournament_id
    WHERE t.active_slot = 1 AND ch.pass IS NOT NULL AND b.status = 'PAID' ORDER BY tickets.serial DESC
  `);
  return { ...toSeats(seats), given: rows.map((row) => ({ ...row, blocked: Boolean(row.blocked), used: row.used?.split(',') ?? [] })) };
}

export function parsePassRequest(body: Record<string, unknown>): PassRequest | { error: string } {
  const { id, pass, quantity } = body;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(id)) return { error: 'Refresh the page and try again.' };
  if (!isPass(pass)) return { error: `Choose ${passNames.ELITE} or ${passNames.VIP}.` };
  const gate = passGates[pass].find((name) => name === body.gate);
  if (!gate) return { error: `${passNames[pass]} is for the ${passGates[pass].join(' or ')} gate.` };
  if (typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > passLimit) return { error: `Give 1 to ${passLimit} passes at a time.` };
  // A free pass has no price or dates to agree on, so only the person is checked.
  const parsed = parseGuestCheckout({ name: body.name, mobile: body.mobile, email: body.email, expectedPricePaise: 1, expectedDates: ['2000-01-01'] }, true);
  return 'error' in parsed ? parsed : { id, pass, gate, quantity, guest: parsed.guest };
}

// A lost reply makes the page send the same request again, which returns the passes already given.
export const givePasses = async (staffId: number, { id, pass, gate, quantity, guest }: PassRequest): Promise<Result> =>
  await withActiveTournamentLock<Result>(async (connection, tournament) => {
    const [[earlier]] = await connection.execute<RowDataPacket[]>('SELECT b.reference, ch.pass FROM bookings AS b JOIN checkout_holds AS ch ON ch.id = b.hold_id WHERE b.hold_id = ?', [id]);
    if (earlier) return earlier.pass ? { status: 200, reference: earlier.reference } : { status: 409, error: 'Refresh the page and try again.' };

    const [days] = await connection.execute<(RowDataPacket & AdmissionDay & { id: number })[]>(
      "SELECT id, local_date AS date, gate_close AS gateClose, status FROM match_days WHERE tournament_id = ? AND status <> 'CANCELLED' ORDER BY local_date", [tournament.id]);
    if (days.some(({ status }) => status === 'DRAFT')) return { status: 409, error: 'Publish every match day in Tournament setup first.' };
    const open = new Set(eligibleSeasonDates(days, new Date(), tournament.timeZone)), covered = days.filter(({ date }) => open.has(date));
    if (!covered.length) return { status: 409, error: 'There is no match day left to give a pass for.' };
    const [[row]] = await connection.execute<SeatRow[]>(seatCounts + 't.id = ?', [tournament.id]);
    const { seats, taken } = toSeats(row), left = Math.max(0, seats[gate] - taken[gate]);
    if (left < quantity) return { status: 409, error: left ? `Only ${left} ${gate} guest ${left === 1 ? 'seat is' : 'seats are'} left.` : `All ${gate} guest seats are given.` };

    const reference = newReference();
    await connection.execute(`
      INSERT INTO checkout_holds (id, tournament_id, category, ticket_type, pass, quantity, unit_price_paise, expires_at) VALUES (?, ?, ?, 'season', ?, ?, 0, UTC_TIMESTAMP(3))
    `, [id, tournament.id, gate, pass, quantity]);
    await connection.query('INSERT INTO checkout_hold_days (hold_id, match_day_id) VALUES ?', [covered.map((day) => [id, day.id])]);
    await connection.execute('INSERT INTO checkout_guests (hold_id, name, mobile, email, policy_version, accepted_at) VALUES (?, ?, ?, ?, ?, UTC_TIMESTAMP(3))',
      [id, guest.name, guest.mobile, guest.email, guest.policyVersion]);
    await connection.execute(`
      INSERT INTO bookings (hold_id, reference, access_hash, amount_paise, status, created_at, paid_at, channel) VALUES (?, ?, ?, 0, 'PAID', UTC_TIMESTAMP(3), UTC_TIMESTAMP(3), 'OFFICE')
    `, [id, reference, tokenHash(bookingToken(id))]);
    if (!await addTickets(connection, tournament.id, id, quantity)) {
      await connection.query('ROLLBACK');
      return { status: 409, error: `All pass numbers up to ${lastNumber} are used.` };
    }
    await recordAudit(connection, staffId, 'pass_given', { pass, gate, quantity }, id);
    return { status: 201, reference };
  }) ?? { status: 409, error: 'There is no active tournament.' };

// The event is locked meanwhile, so two admins never get the same number.
async function addTickets(connection: PoolConnection, tournamentId: number, holdId: string, quantity: number) {
  const [[event]] = await connection.execute<RowDataPacket[]>(`
    SELECT serial_code AS code, (SELECT COALESCE(MAX(serial), ?) FROM tickets WHERE tournament_id = t.id AND serial BETWEEN ? AND ?) AS last FROM tournaments AS t WHERE id = ?
  `, [firstNumber - 1, firstNumber, lastNumber, tournamentId]);
  if (event.last + quantity > lastNumber) return false;
  for (let sequence = 1; sequence <= quantity; sequence++) {
    const id = randomUUID();
    let attempt = 0;
    while ((await connection.execute<RowDataPacket[]>('SELECT 1 FROM tickets WHERE code_hash = ?', [codeHash(ticketCode(id, attempt))]))[0].length) attempt++;
    await connection.execute(`
      INSERT INTO tickets (id, tournament_id, serial_code, serial, hold_id, sequence, qr_hash, code_attempt, code_hash, issued_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(3))
    `, [id, tournamentId, event.code, event.last + sequence, holdId, sequence, qrHash(ticketQrToken(id)), attempt, codeHash(ticketCode(id, attempt))]);
  }
  return true;
}

// Only the guest seats. The seats that are sold stay as they are.
export const saveGuestSeats = async (staffId: number, { gallery, chair }: Record<string, unknown>): Promise<Result> => {
  const usable = (value: unknown): value is number => typeof value === 'number' && Number.isInteger(value) && value >= 0 && value <= 5000;
  if (!usable(gallery) || !usable(chair)) return { status: 400, error: 'Enter the guest seats for Gallery and Chair, from 0 to 5000.' };
  return await withActiveTournamentLock<Result>(async (connection, tournament) => {
    const { taken } = toSeats((await connection.execute<SeatRow[]>(seatCounts + 't.id = ?', [tournament.id]))[0][0]);
    const low = guestGates.find((gate) => taken[gate] > { Gallery: gallery, Chair: chair }[gate]);
    if (low) return { status: 409, error: `${taken[low]} ${low} guest seats are already given, so the number cannot be smaller.` };
    await connection.execute('UPDATE tournaments SET guest_gallery = ?, guest_chair = ? WHERE id = ?', [gallery, chair, tournament.id]);
    await recordAudit(connection, staffId, 'guest_seats_changed', { gallery, chair });
    return { status: 200 };
  }) ?? { status: 409, error: 'There is no active tournament.' };
};
