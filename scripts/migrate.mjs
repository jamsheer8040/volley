import { readFile, readdir } from 'node:fs/promises';
import mysql from 'mysql2/promise';

if (!process.env.DATABASE_URL) throw new Error('Set DATABASE_URL before running migrations.');
const db = await mysql.createConnection({ uri: process.env.DATABASE_URL, multipleStatements: true });
try {
  const [[lock]] = await db.query("SELECT GET_LOCK('courtside_schema_migration', 10) AS acquired");
  if (lock.acquired !== 1) throw new Error('Could not acquire the schema migration lock.');
  await db.query('CREATE TABLE IF NOT EXISTS schema_migrations (name VARCHAR(255) PRIMARY KEY)');
  const directory = new URL('../db/migrations/', import.meta.url);
  const files = (await readdir(directory)).filter((name) => /^\d+_.*\.sql$/.test(name)).sort();
  for (const filename of files) {
    const [previous] = await db.execute('SELECT name FROM schema_migrations WHERE name = ?', [filename]);
    if (previous.length) continue;
    await db.query(await readFile(new URL(filename, directory), 'utf8'));
    await db.execute('INSERT INTO schema_migrations (name) VALUES (?)', [filename]);
    console.log('Applied', filename);
  }
} finally {
  await db.end();
}
