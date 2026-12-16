import { allowAttempt } from '../../../../../src/attempt-limit.ts';
import { ticketPdf } from '../../../../../src/ticket-pdf.ts';
import { readTickets } from '../../../../../src/tickets.ts';

const headers = { 'Cache-Control': 'private, no-store', 'X-Robots-Tag': 'noindex', 'Referrer-Policy': 'no-referrer' };

export async function GET(_request: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const set = process.env.DATABASE_URL ? await readTickets(token) : null;
  if (!set) return Response.json({ error: 'No tickets are available for this booking.' }, { status: 404, headers });
  if (!await allowAttempt('tickets:' + token, 60)) return Response.json({ error: 'Too many downloads. Try again later.' }, { status: 429, headers });
  return new Response(Buffer.from(await ticketPdf(set)), {
    headers: { ...headers, 'Content-Type': 'application/pdf', 'Content-Disposition': `attachment; filename="tickets-${set.booking.reference}.pdf"` },
  });
}
