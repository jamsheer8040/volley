import { asAdmin } from '../../../../src/staff.ts';
import { createStaff, listStaff, updateStaff } from '../../../../src/staff-accounts.ts';

export const GET = (request: Request) => asAdmin(request, async (me, role) => Response.json({ staff: await listStaff(), me, role }));

export const POST = (request: Request) => asAdmin(request, async (adminId) => {
  const { email, role, gate } = await request.json().catch(() => null) ?? {};
  const { status, ...body } = await createStaff(adminId, email, role, gate);
  return Response.json(body, { status });
});

export const PATCH = (request: Request) => asAdmin(request, async (adminId) => {
  const { id, change, gate } = await request.json().catch(() => null) ?? {};
  const { status, ...body } = await updateStaff(adminId, id, change, gate);
  return Response.json(body, { status });
});
