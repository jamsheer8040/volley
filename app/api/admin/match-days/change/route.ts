import { cancelDay, dayCustomers, markTold, moveDay, parseSchedule } from '../../../../../src/day-changes.ts';
import { parseReason } from '../../../../../src/office.ts';
import { eventFrom } from '../../../../../src/db.ts';
import { isCalendarDate } from '../../../../../src/schedule.ts';
import { asAdmin } from '../../../../../src/staff.ts';

const refuse = (error: string, status = 400) => Response.json({ error }, { status });

export const GET = (request: Request) => asAdmin(request, async () => {
  const date = new URL(request.url).searchParams.get('date');
  const customers = isCalendarDate(date) ? await dayCustomers(date, eventFrom(request)) : null;
  return customers ? Response.json({ customers }) : refuse('Match day not found.', 404);
});

export const POST = (request: Request) => asAdmin(request, async (staffId) => {
  const body = await request.json().catch(() => null) ?? {};
  if (!isCalendarDate(body.date)) return refuse('Choose a match day.');
  if (body.action === 'told') {
    return typeof body.reference === 'string' && await markTold(body.date, body.reference, eventFrom(request)) ? Response.json({ saved: true }) : refuse('Booking not found.', 404);
  }
  const note = parseReason(body.note);
  if (!note || note.length > 200) return refuse('Enter a note for customers, from 3 to 200 characters.');
  let result;
  if (body.action === 'move') {
    const next = parseSchedule(body);
    if (!next) return refuse('Choose a valid date. Gate closing must be after opening.');
    result = await moveDay(staffId, body.date, next, note, body.reentry === true, eventFrom(request));
  } else if (body.action === 'cancel') {
    const replacement = body.replacement || null;
    if (replacement !== null && !isCalendarDate(replacement)) return refuse('Choose a valid match day for the tickets.');
    result = await cancelDay(staffId, body.date, replacement, note, body.reentry === true, eventFrom(request));
  } else return refuse('Choose what to change.');
  const { status, ...rest } = result;
  return Response.json(rest, { status });
});
