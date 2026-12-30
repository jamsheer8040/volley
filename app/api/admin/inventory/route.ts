import type { RowDataPacket } from 'mysql2/promise';
import { recordAudit } from '../../../../src/audit.ts';
import { claimedQuantity, database, eventFrom, eventId, withActiveTournamentLock } from '../../../../src/db.ts';
import { isCategory, isUnsignedInt } from '../../../../src/inventory.ts';
import { isCalendarDate } from '../../../../src/schedule.ts';
import { asAdmin, requireAdmin, sameOrigin } from '../../../../src/staff.ts';

export async function GET(request: Request) {
  const denied = await requireAdmin(request);
  if (denied) return denied;
  const [daily] = await database().query<RowDataPacket[]>(`
    SELECT local_date AS date, category, capacity, printed_reserved AS printedReserved,
      daily_price_paise AS pricePaise, daily_sales_open AS salesOpen
    FROM match_day_inventory JOIN match_days ON match_days.id = match_day_id
    JOIN tournaments ON tournaments.id = match_days.tournament_id
    WHERE tournaments.id = ${eventId(eventFrom(request))} ORDER BY local_date, category
  `);
  const [season] = await database().query<RowDataPacket[]>(`
    SELECT category, price_paise AS pricePaise, sales_open AS salesOpen
    FROM season_products JOIN tournaments ON tournaments.id = season_products.tournament_id
    WHERE tournaments.id = ${eventId(eventFrom(request))} ORDER BY category
  `);
  const [[event]] = await database().query<RowDataPacket[]>(`SELECT daily_tickets AS dailyTickets, direct_sales AS directSales FROM tournaments WHERE id = ${eventId(eventFrom(request))}`);
  return Response.json({ daily, season, dailyTickets: Boolean(event?.dailyTickets), directSales: Boolean(event?.directSales) }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PUT(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: 'Invalid origin.' }, { status: 403 });
  const denied = await requireAdmin(request);
  if (denied) return denied;
  const body = await request.json().catch(() => null);
  const { type, category, date, capacity, printedReserved, pricePaise, salesOpen } = body ?? {};
  // A day can be saved with its seats only. It needs a price before daily tickets can be sold.
  const priced = isUnsignedInt(pricePaise) && pricePaise > 0;
  if (!isCategory(category) || typeof salesOpen !== 'boolean' || (!priced && (type !== 'daily' || pricePaise !== null || salesOpen))) {
    return Response.json({ error: 'Provide a category, positive integer price in paise and sales status.' }, { status: 400 });
  }
  if (type === 'season') {
    const saved = await withActiveTournamentLock(async (connection, tournament) => {
      await connection.execute(`
      INSERT INTO season_products (tournament_id, category, price_paise, sales_open)
      VALUES (?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE price_paise = ?, sales_open = ?
      `, [tournament.id, category, pricePaise, salesOpen, pricePaise, salesOpen]);
      return true;
    }, eventFrom(request));
    return saved ? Response.json({ saved: true })
      : Response.json({ error: 'This event is no longer open. Refresh the page.' }, { status: 409 });
  }
  if (type !== 'daily' || !isCalendarDate(date) || !isUnsignedInt(capacity) ||
      !isUnsignedInt(printedReserved) || printedReserved > capacity) {
    return Response.json({ error: 'Provide a match date and capacity that covers the printed allocation.' }, { status: 400 });
  }
  const result = await withActiveTournamentLock(async (connection, tournament) => {
    const [[day]] = await connection.execute<(RowDataPacket & { id: number })[]>(`
      SELECT id FROM match_days WHERE tournament_id = ? AND local_date = ? AND status <> 'CANCELLED'
    `, [tournament.id, date]);
    if (!day) return 'missing';
    const [[existing]] = await connection.execute<(RowDataPacket & { held: string })[]>(`
      SELECT ${claimedQuantity('?', '?')} AS held
    `, [day.id, category]);
    if (capacity - printedReserved < Number(existing.held)) return 'held';
    await connection.execute(`
      INSERT INTO match_day_inventory
        (match_day_id, category, capacity, printed_reserved, daily_price_paise, daily_sales_open)
      VALUES (?, ?, ?, ?, ?, ?)
      ON DUPLICATE KEY UPDATE capacity = ?, printed_reserved = ?, daily_price_paise = ?, daily_sales_open = ?
    `, [day.id, category, capacity, printedReserved, pricePaise, salesOpen, capacity, printedReserved, pricePaise, salesOpen]);
    return 'saved';
  }, eventFrom(request));
  if (result === 'saved') return Response.json({ saved: true });
  const error = result === 'held' ? 'Online capacity cannot be reduced below paid bookings and active reservations.'
    : 'No matching match day in this event.';
  return Response.json({ error }, { status: 409 });
}

const switches = { dailyTickets: 'daily_tickets', directSales: 'direct_sales' } as const;
// Turns daily tickets or direct selling by staff on or off for the whole event. The seats and prices of each day stay saved.
export const PATCH = (request: Request) => asAdmin(request, async (staffId) => {
  const body = await request.json().catch(() => null) ?? {};
  const name = (['dailyTickets', 'directSales'] as const).find((key) => typeof body[key] === 'boolean');
  if (!name) return Response.json({ error: 'Choose on or off.' }, { status: 400 });
  const saved = await withActiveTournamentLock(async (connection, tournament) => {
    await connection.execute(`UPDATE tournaments SET ${switches[name]} = ? WHERE id = ?`, [body[name], tournament.id]);
    await recordAudit(connection, staffId, switches[name] + '_changed', { event: tournament.id, on: body[name] });
    return true;
  }, eventFrom(request));
  return saved ? Response.json({ saved: true }) : Response.json({ error: 'This event is no longer open. Refresh the page.' }, { status: 409 });
});
