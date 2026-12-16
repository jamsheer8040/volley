import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { database, eventFrom, eventId, withActiveTournamentLock } from '../../../../src/db.ts';
import { isCalendarDate, isClockTime } from '../../../../src/schedule.ts';
import { requireAdmin, sameOrigin } from '../../../../src/staff.ts';

export async function GET(request: Request) {
  const denied = await requireAdmin(request);
  if (denied) return denied;
  const [days] = await database().query<RowDataPacket[]>(`
    SELECT local_date AS date, gate_open AS gateOpen, gate_close AS gateClose, status,
      schedule_note AS note, previous_date AS previousDate
    FROM match_days JOIN tournaments ON tournaments.id = match_days.tournament_id
    WHERE tournaments.id = ${eventId(eventFrom(request))} ORDER BY local_date
  `);
  return Response.json({ days }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function PATCH(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: 'Invalid origin.' }, { status: 403 });
  const denied = await requireAdmin(request);
  if (denied) return denied;
  const { date, publish } = await request.json().catch(() => null) ?? {};
  if (!isCalendarDate(date) || publish !== true) {
    return Response.json({ error: 'Choose a match day to publish.' }, { status: 400 });
  }
  const published = await withActiveTournamentLock(async (connection, tournament) => {
    const [result] = await connection.execute<ResultSetHeader>(`
      UPDATE match_days SET status = 'PUBLISHED'
      WHERE tournament_id = ? AND local_date = ? AND status IN ('DRAFT', 'PUBLISHED')
    `, [tournament.id, date]);
    return result.affectedRows;
  }, eventFrom(request));
  return published ? Response.json({ published: true })
    : Response.json({ error: 'This match day is unavailable for publishing.' }, { status: 409 });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: 'Invalid origin.' }, { status: 403 });
  const denied = await requireAdmin(request);
  if (denied) return denied;
  const body = await request.json().catch(() => null);
  const date = body?.date;
  const open = body?.gateOpen ?? null;
  const close = body?.gateClose ?? null;
  if (!isCalendarDate(date) || (open !== null && !isClockTime(open)) || (close !== null && !isClockTime(close)) ||
      (body?.publish !== undefined && typeof body.publish !== 'boolean')) {
    return Response.json({ error: 'Provide a valid match date and optional gate times.' }, { status: 400 });
  }
  const openTime = open?.length === 5 ? open + ':00' : open;
  const closeTime = close?.length === 5 ? close + ':00' : close;
  if (openTime && closeTime && openTime >= closeTime) {
    return Response.json({ error: 'Gate closing must follow opening on the same match day.' }, { status: 400 });
  }
  try {
    const result = await withActiveTournamentLock(async (connection, tournament) => {
      const [saved] = await connection.execute<ResultSetHeader>(`
        INSERT INTO match_days (tournament_id, local_date, gate_open, gate_close, status)
        SELECT id, ?, ?, ?, ? FROM tournaments WHERE id = ? AND ? BETWEEN start_date AND end_date
      `, [date, openTime, closeTime, body.publish ? 'PUBLISHED' : 'DRAFT', tournament.id, date]);
      return saved;
    }, eventFrom(request));
    if (!result?.affectedRows) {
      return Response.json({ error: 'The date must fall within the event dates.' }, { status: 409 });
    }
    return Response.json({ id: result.insertId }, { status: 201 });
  } catch (error) {
    if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error;
    return Response.json({ error: 'There is already a match day on that date.' }, { status: 409 });
  }
}
