import { gateDays } from '../../../../src/gate-list.ts';
import { scannedCsv, scannedTickets } from '../../../../src/scanned.ts';
import { asAdmin } from '../../../../src/staff.ts';

const fail = (error: string, status: number) => Response.json({ error }, { status });

export const GET = (request: Request) => asAdmin(request, async (staffId) => {
  const { searchParams } = new URL(request.url);
  const days = await gateDays();
  if (!days?.dates.length) return fail('No match days are published yet.', 409);
  // Without a date it is today. On a day without a match it is the last match day before today.
  const date = searchParams.get('date') ?? days.dates.filter((day) => day <= days.today).at(-1) ?? days.dates[0];
  if (!days.dates.includes(date)) return fail('Choose a match day.', 400);
  const list = await scannedTickets(days, date);
  return searchParams.has('csv') ? new Response(await scannedCsv(staffId, list), {
    headers: { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': `attachment; filename="scanned-${date}.csv"` },
  }) : Response.json(list);
});
