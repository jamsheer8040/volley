import type { RowDataPacket } from 'mysql2/promise';
import { withCoupon } from './agents.ts';
import { recordAudit } from './audit.ts';
import { database, inTransaction } from './db.ts';
import { csvCell } from './office.ts';
import { passNames, type Pass } from './pass-names.ts';

// "label" is the whole number printed on the ticket: the secret code and the serial number.
export type ListedTicket = {
  serial: number; label: string; name: string; mobile: string; coupon: string | null; agent: string | null; agentId: number | null;
  category: string; pass: Pass | null; blocked: boolean; reference: string;
  // The match days it is for, and the days on which it was already used.
  days: string[]; entered: string[];
};

// Every ticket given for the live event, in number order. Cancelled bookings are left out, because their coupons are free again.
export async function ticketList(agent: number | null = null): Promise<ListedTicket[]> {
  const [rows] = await database().query<(RowDataPacket & Omit<ListedTicket, 'days' | 'entered'> & { days: string | null; entered: string | null })[]>(`
    SELECT tickets.serial, CONCAT(tickets.serial_code, tickets.serial) AS label, cg.name, cg.mobile, c.name AS coupon, c.agent, c.agentId,
      ch.category, ch.pass, tickets.status = 'BLOCKED' AS blocked, b.reference,
      (SELECT GROUP_CONCAT(md.local_date ORDER BY md.local_date) FROM checkout_hold_days AS chd JOIN match_days AS md ON md.id = chd.match_day_id WHERE chd.hold_id = b.hold_id AND md.status = 'PUBLISHED') AS days,
      (SELECT GROUP_CONCAT(md.local_date ORDER BY md.local_date) FROM admissions AS a JOIN match_days AS md ON md.id = a.match_day_id WHERE a.ticket_id = tickets.id AND a.entry_scope IS NOT NULL) AS entered
    FROM tickets JOIN bookings AS b ON b.hold_id = tickets.hold_id JOIN checkout_guests AS cg ON cg.hold_id = b.hold_id
    JOIN checkout_holds AS ch ON ch.id = b.hold_id JOIN tournaments AS t ON t.id = tickets.tournament_id
    ${withCoupon}
    WHERE t.active_slot = 1 AND b.status = 'PAID' AND (? IS NULL OR c.agentId = ?) ORDER BY tickets.serial
  `, [agent, agent]);
  return rows.map((row) => ({ ...row, blocked: Boolean(row.blocked), days: row.days?.split(',') ?? [], entered: row.entered?.split(',') ?? [] }));
}

export async function ticketListCsv(staffId: number, agent: number | null = null) {
  const rows = await ticketList(agent);
  await inTransaction((connection) => recordAudit(connection, staffId, 'ticket_list_downloaded', { rows: rows.length, ...(agent ? { agent } : {}) }));
  const header = ['Ticket number', 'Buyer name', 'Mobile number', 'Coupon number', 'Secret code', 'Agent name', 'Seat', 'Status'];
  const lines = rows.map((row) => [row.serial, row.name, row.mobile.replace(/^\+91/, ''), row.coupon, row.label, row.agent, row.pass ? `${row.category}, ${passNames[row.pass]}` : row.category, row.blocked ? 'Blocked' : 'OK']);
  // The first character tells Excel the file is UTF-8, so Malayalam names open correctly.
  return '\ufeff' + [header, ...lines].map((line) => line.map(csvCell).join(',')).join('\r\n') + '\r\n';
}
