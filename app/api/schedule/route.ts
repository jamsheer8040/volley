import type { RowDataPacket } from 'mysql2/promise';
import { database } from '../../../src/db.ts';

export async function GET() {
  const [days] = await database().query<RowDataPacket[]>(`
    SELECT local_date AS date, gate_open AS gateOpen, gate_close AS gateClose,
      schedule_note AS scheduleNote, time_zone AS timeZone
    FROM match_days JOIN tournaments ON tournaments.id = match_days.tournament_id
    WHERE active_slot = 1 AND status = 'PUBLISHED'
    ORDER BY local_date
  `);
  return Response.json({ days });
}
