import type { RowDataPacket } from 'mysql2/promise';
import { withCoupon } from './agents.ts';
import { recordAudit } from './audit.ts';
import { bookingToken } from './booking-keys.ts';
import { database, inTransaction } from './db.ts';
import { ticketCategories, type Category } from './inventory.ts';
import type { Pass } from './pass-names.ts';
import { isPerPage, type PerPage } from './print-layouts.ts';
import { isCalendarDate } from './schedule.ts';
import { parseSerials, withoutCode } from './serials.ts';
import { ticketSheets, type PrintTicket } from './ticket-pdf.ts';
import { readTickets } from './tickets.ts';

export const printLimit = 400;
type TicketFilter = { date: string | null; category: Category | null; agent?: number | null };
// "serials" are tickets picked one by one. The day, category and number range are not used then.
export type PrintChoice = TicketFilter & { perPage: PerPage; from: number | null; to: number | null; serials: number[] | null };
export type PrintableTicket = { serial: number; label: string; name: string; mobile: string; category: Category; type: 'daily' | 'season'; pass: Pass | null; coupon: number | null; agent: string | null };

export function parseTicketFilter(params: URLSearchParams): TicketFilter | { error: string } {
  const date = params.get('date') || null, category = params.get('category') || null;
  if (date && !isCalendarDate(date)) return { error: 'Choose a match day.' };
  if (category && !ticketCategories.includes(category as Category)) return { error: 'Choose a ticket category.' };
  const agent = params.get('agent') || null;
  if (agent && !/^\d{1,15}$/.test(agent)) return { error: 'Choose an agent.' };
  return { date, category: category as Category | null, agent: agent ? Number(agent) : null };
}

export function parsePrintChoice(params: URLSearchParams): PrintChoice | { error: string } {
  const filter = parseTicketFilter(params), perPage = Number(params.get('perPage'));
  if (!isPerPage(perPage)) return { error: 'Choose 1, 2, 4 or 8 tickets on a page.' };
  if ('error' in filter) return filter;
  const chosen = params.get('serials'), serials = chosen === null ? null : parseSerials(chosen);
  if (chosen !== null && !serials?.length) return { error: 'Choose tickets, or enter numbers like 136, 140, 150-160.' };
  const [from, to] = ['from', 'to'].map((name) => withoutCode(params.get(name) ?? '') || null);
  if ([from, to].some((serial) => serial && !/^\d{1,9}$/.test(serial))) return { error: 'Enter ticket numbers like 136.' };
  if (from && to && Number(from) > Number(to)) return { error: 'The first number must be smaller than the last number.' };
  return { ...filter, perPage, serials, from: from ? Number(from) : null, to: to ? Number(to) : null };
}

// Valid paid tickets of the live event, always in serial number order.
async function findPrintable({ date, category, agent = null, from = null, to = null, serials = null }: TicketFilter & Partial<PrintChoice>) {
  const [rows] = await database().query<(RowDataPacket & PrintableTicket & { holdId: string })[]>(`
    SELECT tickets.hold_id AS holdId, tickets.serial, CONCAT(tickets.serial_code, tickets.serial) AS label, cg.name, RIGHT(cg.mobile, 4) AS mobile, ch.category, ch.ticket_type AS type, ch.pass, c.coupon, c.agent
    FROM tickets JOIN bookings AS b ON b.hold_id = tickets.hold_id JOIN checkout_guests AS cg ON cg.hold_id = b.hold_id
    JOIN checkout_holds AS ch ON ch.id = b.hold_id JOIN tournaments AS t ON t.id = tickets.tournament_id
    ${withCoupon}
    WHERE t.active_slot = 1 AND b.status = 'PAID' AND tickets.status = 'VALID' AND ${serials ? 'tickets.serial IN (?)' : `
      (? IS NULL OR c.agentId = ?) AND (? IS NULL OR ch.category = ?) AND (? IS NULL OR tickets.serial >= ?) AND (? IS NULL OR tickets.serial <= ?)
      AND (? IS NULL OR EXISTS (SELECT 1 FROM checkout_hold_days AS chd JOIN match_days AS md ON md.id = chd.match_day_id
        WHERE chd.hold_id = b.hold_id AND md.local_date = ? AND md.status = 'PUBLISHED'))`}
    ORDER BY tickets.serial
  `, serials ? [serials] : [agent, agent, category, category, from, from, to, to, date, date]);
  return rows;
}

// The list staff pick tickets from. Only the last four digits of the mobile number are needed to tell people apart.
export const listPrintable = async (filter: TicketFilter): Promise<PrintableTicket[]> =>
  (await findPrintable(filter)).map(({ serial, label, name, mobile, category, type, pass, coupon, agent }) => ({ serial, label, name, mobile, category, type, pass, coupon, agent }));

export async function printTickets(staffId: number, choice: PrintChoice) {
  const { perPage, serials } = choice;
  const found = await findPrintable(choice);
  if (!found.length) return { error: serials ? 'These numbers have no valid ticket.' : 'No tickets match this choice.' };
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
  const printed = new Set(tickets.map(serialOf)), missing = serials?.filter((serial) => !printed.has(serial)) ?? [];
  await inTransaction((connection) => recordAudit(connection, staffId, 'tickets_printed', { tickets: tickets.length, first, last }));
  return { pdf, count: tickets.length, first, last, missing };
}
