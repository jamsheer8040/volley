import { createHash, createHmac, randomInt } from 'node:crypto';

// Leaves out characters that are easy to misread: O, 0, I, 1 and L.
export const readableAlphabet = '23456789ABCDEFGHJKMNPQRSTUVWXYZ';

export function newReference() {
  return 'SV' + Array.from({ length: 8 }, () => readableAlphabet[randomInt(readableAlphabet.length)]).join('');
}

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
