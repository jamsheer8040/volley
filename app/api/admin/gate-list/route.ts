import { gateDays, gateList, gateListCsv, paperLimit, savePaperEntries } from '../../../../src/gate-list.ts';
import { isCalendarDate } from '../../../../src/schedule.ts';
import { asAdmin } from '../../../../src/staff.ts';

const fail = (error: string, status = 400) => Response.json({ error }, { status });

export const GET = (request: Request) => asAdmin(request, async (staffId) => {
  const { searchParams } = new URL(request.url);
  const date = searchParams.get('date');
  if (date === null) {
    const days = await gateDays();
    return days ? Response.json(days) : fail('There is no active tournament.', 409);
  }
  if (!isCalendarDate(date)) return fail('Choose a match day.');
  const list = await gateList(staffId, date);
  return searchParams.has('csv') ? new Response(gateListCsv(list), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="gate-list-${date}.csv"` },
  }) : Response.json(list);
});

export const POST = (request: Request) => asAdmin(request, async (staffId) => {
  const { date, serials } = await request.json().catch(() => null) ?? {};
  if (!isCalendarDate(date)) return fail('Choose a match day.');
  if (!Array.isArray(serials) || !serials.length || !serials.every((serial) => Number.isInteger(serial) && serial > 0 && serial < 4_294_967_295)) return fail('Enter the ticket numbers that were ticked.');
  if (serials.length > paperLimit) return fail(`Enter up to ${paperLimit} numbers at a time.`);
  const result = await savePaperEntries(staffId, date, serials);
  return 'error' in result ? fail(result.error, 409) : Response.json(result);
});
