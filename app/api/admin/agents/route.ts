import { changeAgents, readAgents } from '../../../../src/agents.ts';
import { asAdmin } from '../../../../src/staff.ts';

export const GET = (request: Request) => asAdmin(request, async () => Response.json(await readAgents()));

// Every change answers with the new list, so the page always shows what was saved.
export const POST = (request: Request) => asAdmin(request, async (staffId) => {
  const body = await request.json().catch(() => null);
  const result = await changeAgents(staffId, body && typeof body === 'object' ? body : {});
  return 'error' in result ? Response.json(result, { status: 400 }) : Response.json(await readAgents());
});
