import { createHash, createHmac } from 'node:crypto';

export function hasAppSecret() {
  return (process.env.APP_SECRET?.length ?? 0) >= 32;
}

// Derived instead of stored, so a database copy alone cannot open customer bookings
// and the same link can be sent again later.
export function bookingToken(holdId: string) {
  if (!hasAppSecret()) throw new Error('APP_SECRET must have at least 32 characters.');
  return createHmac('sha256', process.env.APP_SECRET!).update('booking:' + holdId).digest('base64url');
}

export const tokenHash = (token: string) => createHash('sha256').update(token).digest();
