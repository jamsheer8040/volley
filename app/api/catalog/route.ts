import { readCatalog } from '../../../src/catalog.ts';

export const dynamic = 'force-dynamic';

export async function GET() {
  if (!process.env.DATABASE_URL) return Response.json({ error: 'Live inventory is unavailable.' }, { status: 503 });
  return Response.json({ catalog: await readCatalog() }, { headers: { 'Cache-Control': 'no-store' } });
}
