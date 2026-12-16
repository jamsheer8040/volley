import { createHmac } from 'node:crypto';
import { hasAppSecret, tokenHash } from './booking-keys.ts';
import { readableAlphabet } from './reference.ts';

// Like booking links, ticket secrets are derived so the same PDF can be made again without storing them.
function derive(purpose: string, value: string) {
  if (!hasAppSecret()) throw new Error('APP_SECRET must have at least 32 characters.');
  return createHmac('sha256', process.env.APP_SECRET!).update(`${purpose}:${value}`).digest();
}

export const ticketQrToken = (ticketId: string) => derive('ticket-qr', ticketId).toString('base64url');
export const qrHash = (token: string) => tokenHash(token);

export function ticketCode(ticketId: string, attempt: number) {
  let number = derive('ticket-code', `${ticketId}:${attempt}`).readBigUInt64BE();
  let code = '';
  for (let index = 0; index < 6; index++) {
    code += readableAlphabet[Number(number % BigInt(readableAlphabet.length))];
    number /= BigInt(readableAlphabet.length);
  }
  return code;
}

// Six characters are easy to guess from a plain hash, so this lookup value needs the secret too.
export const codeHash = (code: string) => derive('ticket-code-lookup', code.trim().toUpperCase());
