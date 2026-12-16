import { asAdmin } from '../../../../src/staff.ts';
import { createScanner, listStaff, updateScanner } from '../../../../src/staff-accounts.ts';

export const GET = (request: Request) => asAdmin(request, async () => Response.json({ staff: await listStaff() }));

export const POST = (request: Request) => asAdmin(request, async (adminId) => {
  const { status, ...body } = await createScanner(adminId, (await request.json().catch(() => null))?.email);
  return Response.json(body, { status });
});

export const PATCH = (request: Request) => asAdmin(request, async (adminId) => {
  const { id, change } = await request.json().catch(() => null) ?? {};
  const { status, ...body } = await updateScanner(adminId, id, change);
  return Response.json(body, { status });
});
