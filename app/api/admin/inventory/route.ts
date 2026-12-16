import type { RowDataPacket } from 'mysql2/promise';
import { claimedQuantity, database, eventFrom, eventId, withActiveTournamentLock } from '../../../../src/db.ts';
import { isCategory, isUnsignedInt } from '../../../../src/inventory.ts';
import { isCalendarDate } from '../../../../src/schedule.ts';
import { requireAdmin, sameOrigin } from '../../../../src/staff.ts';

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
  return Response.json({ daily, season }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PUT(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: 'Invalid origin.' }, { status: 403 });
  const denied = await requireAdmin(request);
  if (denied) return denied;
  const body = await request.json().catch(() => null);
  const { type, category, date, capacity, printedReserved, pricePaise, salesOpen } = body ?? {};
  if (!isCategory(category) || !isUnsignedInt(pricePaise) || pricePaise === 0 || typeof salesOpen !== 'boolean') {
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
