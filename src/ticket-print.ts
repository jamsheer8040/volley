import type { RowDataPacket } from 'mysql2/promise';
import { recordAudit } from './audit.ts';
import { bookingToken } from './booking-keys.ts';
import { database, inTransaction } from './db.ts';
import { ticketCategories, type Category } from './inventory.ts';
import { isCalendarDate } from './schedule.ts';
import { ticketSheets, type PerPage, type PrintTicket } from './ticket-pdf.ts';
import { readTickets } from './tickets.ts';

export const printLimit = 400;
export type PrintChoice = { perPage: PerPage; date: string | null; category: Category | null; from: number | null; to: number | null };

export function parsePrintChoice(params: URLSearchParams): PrintChoice | { error: string } {
  const perPage = Number(params.get('perPage')), date = params.get('date') || null, category = params.get('category') || null;
  if (perPage !== 1 && perPage !== 2 && perPage !== 4) return { error: 'Choose 1, 2 or 4 tickets on a page.' };
  if (date && !isCalendarDate(date)) return { error: 'Choose a match day.' };
  if (category && !ticketCategories.includes(category as Category)) return { error: 'Choose a ticket category.' };
  const [from, to] = ['from', 'to'].map((name) => params.get(name) || null);
  if ([from, to].some((serial) => serial && !/^\d{1,9}$/.test(serial))) return { error: 'Enter ticket numbers like 8041.' };
  if (from && to && Number(from) > Number(to)) return { error: 'The first number must be smaller than the last number.' };
  return { perPage, date, category: category as Category | null, from: from ? Number(from) : null, to: to ? Number(to) : null };
}

// Valid paid tickets of the live event, always in serial number order.
export async function printTickets(staffId: number, { perPage, date, category, from, to }: PrintChoice) {
  const [found] = await database().execute<(RowDataPacket & { holdId: string; serial: number })[]>(`
    SELECT tickets.hold_id AS holdId, tickets.serial FROM tickets JOIN bookings AS b ON b.hold_id = tickets.hold_id
    JOIN checkout_holds AS ch ON ch.id = b.hold_id JOIN tournaments AS t ON t.id = tickets.tournament_id
    WHERE t.active_slot = 1 AND b.status = 'PAID' AND tickets.status = 'VALID'
      AND (? IS NULL OR ch.category = ?) AND (? IS NULL OR tickets.serial >= ?) AND (? IS NULL OR tickets.serial <= ?)
      AND (? IS NULL OR EXISTS (SELECT 1 FROM checkout_hold_days AS chd JOIN match_days AS md ON md.id = chd.match_day_id
        WHERE chd.hold_id = b.hold_id AND md.local_date = ? AND md.status = 'PUBLISHED'))
    ORDER BY tickets.serial
  `, [category, category, from, from, to, to, date, date]);
  if (!found.length) return { error: 'No tickets match this choice.' };
  if (found.length > printLimit) {
    return { error: `${found.length} tickets match, and one file holds up to ${printLimit}. Print numbers ${found[0].serial} to ${found[printLimit - 1].serial} first, then start from ${found[printLimit].serial}.` };
  }
  const wanted = new Set(found.map(({ serial }) => serial)), holds = [...new Set(found.map(({ holdId }) => holdId))];
  const tickets: PrintTicket[] = [];
  // A few bookings at a time, so printing does not hold up the gate or sales.
  for (let start = 0; start < holds.length; start += 4) {
    for (const set of await Promise.all(holds.slice(start, start + 4).map((holdId) => readTickets(bookingToken(holdId))))) {
      set?.tickets.forEach(({ serial }, index) => { if (wanted.has(serial)) tickets.push({ set, index }); });
    }
  }
  const serialOf = ({ set, index }: PrintTicket) => set.tickets[index].serial;
  tickets.sort((a, b) => serialOf(a) - serialOf(b));
  if (!tickets.length) return { error: 'No tickets match this choice.' };
  const first = serialOf(tickets[0]), last = serialOf(tickets.at(-1)!);
  const pdf = await ticketSheets(tickets, perPage);
  await inTransaction((connection) => recordAudit(connection, staffId, 'tickets_printed', { tickets: tickets.length, first, last }));
  return { pdf, count: tickets.length, first, last };
}
