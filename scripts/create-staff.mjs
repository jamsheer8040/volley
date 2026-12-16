import mysql from 'mysql2/promise';
import { hashPassword } from '../src/password.ts';

const [, , rawEmail, role] = process.argv;
const email = rawEmail?.trim().toLowerCase();
if (!email || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) || !['SUPER_ADMIN', 'ADMIN', 'SCANNER', 'ISSUER'].includes(role)) {
  throw new Error('Usage: npm run staff:create -- email@example.com SUPER_ADMIN|ADMIN|SCANNER|ISSUER');
}
let input = '';
process.stdin.setEncoding('utf8');
for await (const chunk of process.stdin) input += chunk;
const password = input.replace(/\r?\n$/, '');
if (password.length < 12 || password.length > 128) throw new Error('Pass a 12–128 character password over stdin.');
if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL before creating staff.');
const db = await mysql.createConnection(process.env.DATABASE_URL);
try {
  await db.execute('INSERT INTO staff (email, password_hash, role) VALUES (?, ?, ?)', [
    email, await hashPassword(password), role,
  ]);
  console.log(`Created ${role} account for ${email}`);
} finally {
  await db.end();
}
