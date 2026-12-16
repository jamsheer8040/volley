import type { ResultSetHeader, RowDataPacket } from 'mysql2/promise';
import { database, eventFrom, eventId } from '../../../../src/db.ts';
import { readEvent } from '../../../../src/events.ts';
import { isCalendarDate, isTimeZone } from '../../../../src/schedule.ts';
import { requireAdmin, sameOrigin } from '../../../../src/staff.ts';

export async function GET(request: Request) {
  const denied = await requireAdmin(request);
  if (denied) return denied;
  const [[tournament]] = await database().query<RowDataPacket[]>(
    `SELECT id, name, venue, time_zone, start_date, end_date, kind FROM tournaments WHERE id = ${eventId(eventFrom(request))}`,
  );
  return Response.json({ tournament: tournament ?? null, live: await readEvent('live'), real: await readEvent('real') }, { headers: { 'Cache-Control': 'no-store' } });
}

export async function POST(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: 'Invalid origin.' }, { status: 403 });
  const denied = await requireAdmin(request);
  if (denied) return denied;
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const venue = typeof body?.venue === 'string' ? body.venue.trim() : '';
  const start = body?.startDate;
  const end = body?.endDate;
  if (!name || name.length > 160 || !venue || venue.length > 200 ||
      !isTimeZone(body?.timeZone) || !isCalendarDate(start) || !isCalendarDate(end) || start > end) {
    return Response.json({ error: 'Provide a valid name, venue, time zone and date range.' }, { status: 400 });
  }
  try {
    const [result] = await database().execute<ResultSetHeader>(
      'INSERT INTO tournaments (name, venue, time_zone, start_date, end_date) VALUES (?, ?, ?, ?, ?)',
      [name, venue, body.timeZone, start, end],
    );
    return Response.json({ id: result.insertId }, { status: 201 });
  } catch (error) {
    if ((error as { code?: string }).code !== 'ER_DUP_ENTRY') throw error;
    return Response.json({ error: 'An active tournament already exists.' }, { status: 409 });
  }
}
