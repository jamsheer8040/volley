import type { PoolConnection, RowDataPacket } from 'mysql2/promise';
import { claimedQuantity, withActiveTournamentLock, type ActiveTournament } from './db.ts';
import { dailyAvailability, seasonAvailability, type Category, type DayInventory, type SeasonProduct } from './inventory.ts';
import { eligibleSeasonDates, type AdmissionDay } from './schedule.ts';
import { holdExpiration, holdMinutes, orderHoldMinutes, orderTicketLimit } from './hold-rules.ts';
import { bookingToken, newReference, tokenHash } from './booking-keys.ts';
import { matchesGuestQuote, type GuestCheckout } from './guest-checkout.ts';

export type HoldRequest = {
  id: string;
  category: Category;
  quantity: number;
} & ({ type: 'daily'; date: string } | { type: 'season'; date: null });

type MatchDay = RowDataPacket & AdmissionDay & { id: number };
type HoldRow = RowDataPacket & {
  tournamentId: number; id: string; category: Category; ticketType: HoldRequest['type'];
  quantity: number; unitPricePaise: number; requestedDate: string | null; expiresAt: string;
  reference: string; channel: Channel;
};
export type Channel = 'ONLINE' | 'WHATSAPP' | 'OFFICE';

const asUtc = (value: string) => new Date(value.replace(' ', 'T') + 'Z');
const sqlDateTime = (value: Date) => value.toISOString().slice(0, -1).replace('T', ' ');

function holdSummary(hold: Pick<HoldRow, 'id' | 'quantity' | 'unitPricePaise' | 'reference' | 'channel'>, expiresAt: Date, dates: string[]) {
  return {
    id: hold.id, reference: hold.reference, channel: hold.channel, token: bookingToken(hold.id), expiresAt: expiresAt.toISOString(), quantity: hold.quantity,
    dates, unitPricePaise: hold.unitPricePaise, totalPaise: hold.quantity * hold.unitPricePaise,
  };
}

export async function createHold(request: HoldRequest, guest: GuestCheckout) {
  return await withActiveTournamentLock((connection, tournament) => placeHold(connection, tournament, request, guest, tournament.mode))
    ?? { status: 409, error: 'There is no active tournament.' };
}

// Runs inside withActiveTournamentLock, so nothing else can take places at the same time.
// A paper coupon was sold already, so it keeps its own price and works while public sales are closed. It still needs a free seat.
export async function placeHold(connection: PoolConnection, tournament: ActiveTournament, request: HoldRequest, guest: GuestCheckout, channel: Channel, couponPaise?: number) {
  const [[clock]] = await connection.query<(RowDataPacket & { currentUtc: string })[]>('SELECT UTC_TIMESTAMP(3) AS currentUtc');
  const now = asUtc(clock.currentUtc);
  const [[previous]] = await connection.execute<HoldRow[]>(`
    SELECT id, tournament_id AS tournamentId, category, ticket_type AS ticketType, quantity,
      unit_price_paise AS unitPricePaise, requested_date AS requestedDate, expires_at AS expiresAt,
      bookings.reference, bookings.channel
    FROM checkout_holds LEFT JOIN bookings ON bookings.hold_id = checkout_holds.id WHERE id = ?
  `, [request.id]);
  if (previous) {
    if (!previous.reference || previous.tournamentId !== tournament.id || previous.category !== request.category ||
        previous.ticketType !== request.type || previous.quantity !== request.quantity || previous.requestedDate !== request.date) {
      return { status: 409, error: 'This reservation key is already in use.' };
    }
    const expiresAt = asUtc(previous.expiresAt);
    if (expiresAt <= now) return { status: 409, error: 'Your reservation expired. Please refresh availability and try again.' };
    const [[contact]] = await connection.execute<(RowDataPacket & Pick<GuestCheckout, 'name' | 'mobile' | 'email' | 'policyVersion'>)[]>(`
      SELECT name, mobile, email, policy_version AS policyVersion FROM checkout_guests WHERE hold_id = ?
    `, [request.id]);
    if (!contact || contact.name !== guest.name || contact.mobile !== guest.mobile ||
        contact.email !== guest.email || contact.policyVersion !== guest.policyVersion) {
      return { status: 409, error: 'This reservation key is already in use.' };
    }
    const [days] = await connection.execute<(RowDataPacket & { date: string })[]>(`
      SELECT local_date AS date FROM checkout_hold_days JOIN match_days ON match_days.id = match_day_id
      WHERE hold_id = ? ORDER BY local_date
    `, [request.id]);
    const dates = days.map(({ date }) => date);
    if (!matchesGuestQuote(guest, previous.unitPricePaise, dates)) {
      return { status: 409, error: 'This reservation key is already in use.' };
    }
    return { status: 200, hold: holdSummary(previous, expiresAt, dates) };
  }

  if (request.type === 'daily' && !tournament.dailyTickets) return { status: 409, error: 'Daily tickets are not on sale. Choose a season ticket.' };
  // Customers book at most ten at a time, so one person cannot hold a whole category. Staff sales have no limit.
  if (channel !== 'OFFICE' && request.quantity > orderTicketLimit) return { status: 409, error: `You can book up to ${orderTicketLimit} tickets at a time.` };
  if (channel === 'WHATSAPP') {
    // Compare the last ten digits, because the country code is optional.
    const [[open]] = await connection.execute<RowDataPacket[]>(`
      SELECT 1 FROM bookings AS b JOIN checkout_holds AS ch ON ch.id = b.hold_id JOIN checkout_guests AS cg ON cg.hold_id = b.hold_id
      WHERE ch.tournament_id = ? AND ch.expires_at > UTC_TIMESTAMP(3) AND b.status = 'PENDING_PAYMENT' AND b.channel = 'WHATSAPP'
        AND RIGHT(cg.mobile, 10) = ? LIMIT 1
    `, [tournament.id, guest.mobile.slice(-10)]);
    if (open) return { status: 409, error: 'This mobile number already has an order waiting for payment. Complete that order first, or ask the organizer to release it.' };
  }

  const [days] = await connection.execute<MatchDay[]>(`
    SELECT id, local_date AS date, gate_close AS gateClose, status
    FROM match_days WHERE tournament_id = ? AND status = 'PUBLISHED' ORDER BY local_date
  `, [tournament.id]);
  const eligible = new Set(eligibleSeasonDates(days, now, tournament.timeZone));
  const covered = days.filter(({ date }) => eligible.has(date) && (request.type === 'season' || date === request.date));
  if (!covered.length) return { status: 409, error: 'Sales are closed for these dates.' };

  const [rows] = await connection.query<(RowDataPacket & DayInventory & { dayId: number })[]>(`
    SELECT inventory.match_day_id AS dayId, inventory.category, inventory.capacity,
      inventory.printed_reserved AS printedReserved, inventory.daily_price_paise AS pricePaise,
      inventory.daily_sales_open AS salesOpen,
      ${claimedQuantity('inventory.match_day_id', 'inventory.category')} AS heldQuantity
    FROM match_day_inventory AS inventory WHERE inventory.match_day_id IN (?) AND inventory.category = ?
  `, [covered.map(({ id }) => id), request.category]);
  const inventory = covered.map(({ id }) => rows.filter(({ dayId }) => dayId === id));
  const [season] = couponPaise ? [[{ category: request.category, pricePaise: couponPaise, salesOpen: true }]] : request.type === 'season'
    ? await connection.execute<(RowDataPacket & SeasonProduct)[]>(`
        SELECT category, price_paise AS pricePaise, sales_open AS salesOpen
        FROM season_products WHERE tournament_id = ? AND category = ?
      `, [tournament.id, request.category])
    : [[]];
  const offer = request.type === 'daily'
    ? dailyAvailability(inventory[0])[request.category]
    : seasonAvailability(season, inventory)[request.category];
  if (offer.status !== 'Available' || offer.pricePaise === null) {
    return { status: 409, error: offer.status === 'Sold Out' ? 'This category is sold out.'
      : couponPaise ? `Set the ${request.category} seats for every match day in Tournament setup first.` : 'Sales are closed for this category.' };
  }
  if (request.quantity > offer.remaining) {
    return { status: 409, error: 'Please reduce the ticket quantity.', remaining: offer.remaining };
  }
  const dates = covered.map(({ date }) => date);
  if (!matchesGuestQuote(guest, offer.pricePaise, dates)) {
    return { status: 409, error: 'The ticket price or covered dates changed. Refresh availability and review your selection.' };
  }

  const expiresAt = holdExpiration(covered, now, tournament.timeZone, channel === 'WHATSAPP' ? orderHoldMinutes : holdMinutes);
  await connection.execute(`
    INSERT INTO checkout_holds (id, tournament_id, category, ticket_type, quantity, unit_price_paise, requested_date, expires_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `, [request.id, tournament.id, request.category, request.type, request.quantity, offer.pricePaise, request.date, sqlDateTime(expiresAt)]);
  await connection.query('INSERT INTO checkout_hold_days (hold_id, match_day_id) VALUES ?', [
    covered.map(({ id }) => [request.id, id]),
  ]);
  await connection.execute(`
    INSERT INTO checkout_guests (hold_id, name, mobile, email, policy_version, accepted_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `, [request.id, guest.name, guest.mobile, guest.email, guest.policyVersion, sqlDateTime(now)]);
  const reference = newReference();
  await connection.execute(`
    INSERT INTO bookings (hold_id, reference, access_hash, amount_paise, created_at, channel) VALUES (?, ?, ?, ?, ?, ?)
  `, [request.id, reference, tokenHash(bookingToken(request.id)), request.quantity * offer.pricePaise, sqlDateTime(now), channel]);
  return { status: 201, hold: holdSummary({
    id: request.id, reference, channel, quantity: request.quantity, unitPricePaise: offer.pricePaise,
  }, expiresAt, dates) };
}
