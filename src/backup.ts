import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { gzip } from 'node:zlib';
import { recordAudit } from './audit.ts';
import { inTransaction } from './db.ts';

const run = promisify(execFile), compress = promisify(gzip);

// The same kind of copy the server makes by itself, so both are restored the same way (see deploy/README.md).
export async function databaseBackup(staffId: number) {
  const { hostname, port, username, password, pathname } = new URL(process.env.DATABASE_URL!);
  const { stdout } = await run(process.env.MYSQLDUMP || 'mysqldump', [
    // One moment in time, without stopping sales or the gate. The website's own database user may not read tablespaces.
    '--single-transaction', '--no-tablespaces', '--hex-blob', '--get-server-public-key',
    `--host=${hostname}`, `--port=${port || 3306}`, `--user=${decodeURIComponent(username)}`, decodeURIComponent(pathname.slice(1)),
  ], {
    // The password is not in the command, because other programs on the server can read commands.
    env: { ...process.env, MYSQL_PWD: decodeURIComponent(password) },
    encoding: 'buffer', maxBuffer: 512 * 1024 * 1024, timeout: 120_000, windowsHide: true,
  });
  // A copy that stopped halfway must never look like a good one.
  if (!stdout.subarray(-200).includes('-- Dump completed')) throw new Error('The database copy is not complete.');
  const file = await compress(stdout);
  await inTransaction((connection) => recordAudit(connection, staffId, 'backup_downloaded', { bytes: file.length }));
  const time = new Date().toLocaleString('sv-SE', { timeZone: 'Asia/Kolkata', dateStyle: 'short', timeStyle: 'short' });
  return { file, name: `finser-backup-${time.replace(' ', '-').replace(':', '')}.sql.gz` };
}
