import type { RowDataPacket } from 'mysql2/promise';
import { database } from './db.ts';
import { dailyAvailability, seasonAvailability, type CategoryAvailability, type DayInventory, type SeasonProduct } from './inventory.ts';
import { eligibleSeasonDates, type AdmissionDay } from './schedule.ts';

export type Catalog = {
  tournament: { name: string; venue: string; startDate: string; endDate: string };
  days: { date: string; note: string | null; availability: CategoryAvailability }[];
  season: CategoryAvailability;
};

type TournamentRow = RowDataPacket & Catalog['tournament'] & { id: number; timeZone: string };
type DayRow = RowDataPacket & AdmissionDay & { id: number; note: string | null };
type InventoryRow = RowDataPacket & DayInventory & { matchDayId: number };

export async function readCatalog(now = new Date()): Promise<Catalog | null> {
  const connection = await database().getConnection();
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await connection.query('START TRANSACTION READ ONLY');
    const [[tournament]] = await connection.query<TournamentRow[]>(`
      SELECT id, name, venue, start_date AS startDate, end_date AS endDate, time_zone AS timeZone
      FROM tournaments WHERE active_slot = 1
    `);
    if (!tournament) { await connection.commit(); return null; }
    const [days] = await connection.execute<DayRow[]>(`
      SELECT id, local_date AS date, gate_close AS gateClose, status, schedule_note AS note
      FROM match_days WHERE tournament_id = ? AND status = 'PUBLISHED' ORDER BY local_date
    `, [tournament.id]);
    const [inventory] = await connection.execute<InventoryRow[]>(`
      SELECT inventory.match_day_id AS matchDayId, inventory.category, capacity, printed_reserved AS printedReserved,
        daily_price_paise AS pricePaise, daily_sales_open AS salesOpen,
        (
          SELECT COALESCE(SUM(ch.quantity), 0)
          FROM checkout_hold_days AS hd JOIN checkout_holds AS ch ON ch.id = hd.hold_id
          WHERE hd.match_day_id = inventory.match_day_id
            AND ch.category = inventory.category AND ch.expires_at > UTC_TIMESTAMP(3)
        ) AS heldQuantity
      FROM match_day_inventory AS inventory JOIN match_days ON match_days.id = inventory.match_day_id
      WHERE match_days.tournament_id = ? AND match_days.status = 'PUBLISHED'
    `, [tournament.id]);
    const [season] = await connection.execute<(RowDataPacket & SeasonProduct)[]>(`
      SELECT category, price_paise AS pricePaise, sales_open AS salesOpen
      FROM season_products WHERE tournament_id = ?
    `, [tournament.id]);
    await connection.commit();

    const eligible = new Set(eligibleSeasonDates(days, now, tournament.timeZone));
    const eligibleDays = days.filter(({ date }) => eligible.has(date));
    const allocations = eligibleDays.map(({ id }) => inventory.filter(({ matchDayId }) => matchDayId === id));
    return {
      tournament: { name: tournament.name, venue: tournament.venue, startDate: tournament.startDate, endDate: tournament.endDate },
      days: eligibleDays.map(({ date, note }, index) => ({ date, note, availability: dailyAvailability(allocations[index]) })),
      season: seasonAvailability(season, allocations),
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}
