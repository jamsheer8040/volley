import type { RowDataPacket } from 'mysql2/promise';
import { claimedQuantity, database } from './db.ts';
import { dailyAvailability, seasonAvailability, type CategoryAvailability, type DayInventory, type SeasonProduct } from './inventory.ts';
import { changeNote, eligibleSeasonDates, type AdmissionDay } from './schedule.ts';

export type Catalog = {
  tournament: { name: string; venue: string; startDate: string; endDate: string; test: boolean };
  days: { date: string; note: string | null; availability: CategoryAvailability }[];
  season: CategoryAvailability;
  // Off when the event sells season tickets only.
  dailyTickets: boolean;
};

type TournamentRow = RowDataPacket & Omit<Catalog['tournament'], 'test'> & { kind: string; id: number; timeZone: string; dailyTickets: number };
type DayRow = RowDataPacket & AdmissionDay & { id: number; note: string | null; previousDate: string | null };
type InventoryRow = RowDataPacket & DayInventory & { matchDayId: number };

export async function readCatalog(now = new Date()): Promise<Catalog | null> {
  const connection = await database().getConnection();
  try {
    await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    await connection.query('START TRANSACTION READ ONLY');
    const [[tournament]] = await connection.query<TournamentRow[]>(`
      SELECT id, name, venue, start_date AS startDate, end_date AS endDate, time_zone AS timeZone, kind, daily_tickets AS dailyTickets
      FROM tournaments WHERE active_slot = 1
    `);
    if (!tournament) { await connection.commit(); return null; }
    const [days] = await connection.execute<DayRow[]>(`
      SELECT id, local_date AS date, gate_close AS gateClose, status, schedule_note AS note, previous_date AS previousDate
      FROM match_days WHERE tournament_id = ? AND status = 'PUBLISHED' ORDER BY local_date
    `, [tournament.id]);
    const [inventory] = await connection.execute<InventoryRow[]>(`
      SELECT inventory.match_day_id AS matchDayId, inventory.category, capacity, printed_reserved AS printedReserved,
        daily_price_paise AS pricePaise, daily_sales_open AS salesOpen,
        ${claimedQuantity('inventory.match_day_id', 'inventory.category')} AS heldQuantity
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
      tournament: { name: tournament.name, venue: tournament.venue, startDate: tournament.startDate, endDate: tournament.endDate, test: tournament.kind === 'TEST' },
      days: eligibleDays.map(({ date, note, previousDate }, index) => ({ date, note: changeNote(note, previousDate), availability: dailyAvailability(tournament.dailyTickets ? allocations[index] : []) })),
      season: seasonAvailability(season, allocations),
      dailyTickets: Boolean(tournament.dailyTickets),
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}
