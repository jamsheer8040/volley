import { randomBytes, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const deriveKey = promisify(scrypt);

export async function hashPassword(password: string) {
  const salt = randomBytes(16);
  const hash = await deriveKey(password, salt, 64) as Buffer;
  return `${salt.toString('hex')}:${hash.toString('hex')}`;
}

const dummyHash = `${'0'.repeat(32)}:${'0'.repeat(128)}`;

export async function verifyPassword(password: string, storedHash?: string) {
  const [salt, hash] = (storedHash ?? dummyHash).split(':');
  const expected = Buffer.from(hash, 'hex');
  const actual = await deriveKey(password, Buffer.from(salt, 'hex'), 64) as Buffer;
  return expected.length === actual.length && timingSafeEqual(expected, actual) && Boolean(storedHash);
}
