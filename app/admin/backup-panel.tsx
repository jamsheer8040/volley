'use client';

import { RequestError, type PanelProps } from './request.ts';

export default function BackupPanel({ busy, run, setNotice }: PanelProps) {
  const download = () => void run(async () => {
    const response = await fetch('/api/admin/backup', { method: 'POST', cache: 'no-store' });
    if (!response.ok) throw new RequestError((await response.json().catch(() => null))?.error ?? 'The backup could not be made. Try again.', response.status);
    const file = await response.blob(), url = URL.createObjectURL(file);
    const link = Object.assign(document.createElement('a'), { href: url, download: /filename="(.+)"/.exec(response.headers.get('Content-Disposition') ?? '')?.[1] ?? 'finser-backup.sql.gz' });
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 60_000);
    setNotice(`Backup downloaded: ${link.download} (${Math.max(1, Math.round(file.size / 1024))} KB).`);
  });

  return <section className="admin-card">
    <h2>Backup</h2>
    <p>Downloads one file with everything in the app: tickets, buyers, coupons, agents, payments, entries, accounts and settings. Keep a copy outside the server, for example after each day of giving tickets.</p>
    <p>The file has every buyer&apos;s name and mobile number, so do not share it. The server&apos;s secret key is not in it, so save that key too. Without it, tickets already printed still scan, but ticket links and new prints stop working.</p>
    <button type="button" disabled={busy} onClick={download}>{busy ? 'Please wait…' : 'Download backup'}</button>
  </section>;
}
