import { exportBookings } from '../../../../../src/office.ts';
import { asAdmin } from '../../../../../src/staff.ts';

export const GET = (request: Request) => asAdmin(request, async (staffId) => new Response(await exportBookings(staffId), {
  headers: {
    'Content-Type': 'text/csv; charset=utf-8',
    'Content-Disposition': `attachment; filename="bookings-${new Date().toISOString().slice(0, 10)}.csv"`,
  },
}));
