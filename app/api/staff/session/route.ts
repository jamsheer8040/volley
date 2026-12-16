import { database } from '../../../../src/db.ts';
import { verifyPassword } from '../../../../src/password.ts';
import { allowLoginAttempt, createSession, getStaff, revokeSession, sameOrigin, sessionCookie, type StaffAccount } from '../../../../src/staff.ts';

const privateHeaders = { 'Cache-Control': 'no-store' };

export async function POST(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: 'Invalid origin.' }, { status: 403 });
  const body = await request.json().catch(() => null);
  const email = typeof body?.email === 'string' ? body.email.trim().toLowerCase() : '';
  const password = body?.password;
  if (email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) ||
      typeof password !== 'string' || password.length < 12 || password.length > 128) {
    return Response.json({ error: 'Invalid credentials.' }, { status: 400, headers: privateHeaders });
  }
  if (!await allowLoginAttempt(email)) {
    return Response.json({ error: 'Too many attempts. Try again later.' }, { status: 429, headers: privateHeaders });
  }
  const [[staff]] = await database().execute<StaffAccount[]>(
    'SELECT id, role, password_hash FROM staff WHERE email = ? AND active', [email],
  );
  if (!await verifyPassword(password, staff?.password_hash) || !staff) {
    return Response.json({ error: 'Invalid credentials.' }, { status: 401, headers: privateHeaders });
  }
  await revokeSession(request);
  const token = await createSession(staff.id);
  return Response.json({ role: staff.role }, { headers: { ...privateHeaders, 'Set-Cookie': sessionCookie(token) } });
}

export async function GET(request: Request) {
  const staff = await getStaff(request);
  return staff
    ? Response.json({ role: staff.role }, { headers: privateHeaders })
    : Response.json({ error: 'Sign in required.' }, { status: 401, headers: privateHeaders });
}

export async function DELETE(request: Request) {
  if (!sameOrigin(request)) return Response.json({ error: 'Invalid origin.' }, { status: 403 });
  await revokeSession(request);
  return new Response(null, { status: 204, headers: { ...privateHeaders, 'Set-Cookie': sessionCookie('', 0) } });
}
