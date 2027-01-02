import { givePasses, parsePassRequest, readPasses, saveGuestSeats } from '../../../../src/passes.ts';
import { asAdmin } from '../../../../src/staff.ts';

export const GET = (request: Request) => asAdmin(request, async () => Response.json(await readPasses()));

// Nothing is paid for a pass, so only admins can give one, and the history keeps who did.
export const POST = (request: Request) => asAdmin(request, async (staffId) => {
  const wanted = parsePassRequest(await request.json().catch(() => null) ?? {});
  if ('error' in wanted) return Response.json(wanted, { status: 400 });
  const { status, ...result } = await givePasses(staffId, wanted);
  return Response.json(result, { status });
});

export const PUT = (request: Request) => asAdmin(request, async (staffId) => {
  const { status, ...result } = await saveGuestSeats(staffId, await request.json().catch(() => null) ?? {});
  return Response.json(result, { status });
});
