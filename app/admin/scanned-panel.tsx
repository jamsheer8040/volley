'use client';

import { useEffect, useRef, useState } from 'react';
import type { Scanned } from '../../src/scanned.ts';
import { formatDate, request, type PanelProps } from './request.ts';

const api = '/api/admin/scanned';
type Props = PanelProps & { onOpen: (reference: string) => void };

// How many people were let in at each gate on one match day, and who they are.
export default function ScannedPanel({ busy, run, setNotice, onOpen }: Props) {
  const [list, setList] = useState<Scanned>();
  const [gate, setGate] = useState('all');
  const [made, setMade] = useState(0);

  const load = async (date?: string) => {
    setList(await request<Scanned>(date ? `${api}?date=${date}` : api));
    setMade(Date.now());
  };
  // Right after sign-in the page is still busy, so wait for it before the first load.
  const started = useRef(false);
  useEffect(() => {
    if (busy || started.current) return;
    started.current = true;
    void run(load);
  }, [busy]);

  if (!list) return <section className="admin-card"><h2>Scanned tickets</h2><p>{busy ? 'Loading…' : 'The list could not be loaded.'}</p>{!busy && <button type="button" onClick={() => void run(load)}>Try again</button>}</section>;
  const { days, date, counts, entries } = list;
  const time = (at: string | number) => new Date(at).toLocaleTimeString('en-IN', { timeStyle: 'short', timeZone: days.timeZone });
  const sum = (key: 'entered' | 'tickets') => counts.reduce((total, count) => total + count[key], 0);
  const rows = entries.filter((entry) => gate === 'all' || entry.gate === gate);

  return <>
    <section className="admin-card no-print">
      <h2>Scanned tickets</h2>
      <p>Everyone who was let in on one match day. Press Refresh for the latest numbers.</p>
      <div className="admin-search">
        <label>Match day<select value={date} disabled={busy} onChange={(event) => { const next = event.target.value; void run(() => load(next)); }}>
          {days.dates.map((day) => <option key={day} value={day}>{formatDate(day)}{day === days.today ? ' (today)' : ''}</option>)}
        </select></label>
        <label>Show in the list<select value={gate} onChange={(event) => setGate(event.target.value)}>
          <option value="all">All gates</option>{counts.map((count) => <option key={count.gate}>{count.gate}</option>)}
        </select></label>
      </div>
      <div className="admin-links">
        <button type="button" disabled={busy} onClick={() => void run(async () => { await load(date); setNotice('The list is up to date.'); })}>Refresh</button>
        <a href={`${api}?date=${date}&csv`} download>Download all gates for Excel (CSV)</a>
        <button type="button" disabled={busy || !rows.length} onClick={() => window.print()}>Print or save as PDF</button>
      </div>
    </section>
    <section className="admin-card gate-sheet scanned-list">
      <h2>Let in on {formatDate(date)}</h2>
      <p role="status">{days.event} · Counted at {time(made)}</p>
      <dl className="agent-figures">
        {counts.map((count) => <div key={count.gate}><dt>{count.gate}</dt><dd>{count.entered} <small>of {count.tickets}</small></dd></div>)}
        <div><dt>Total</dt><dd>{sum('entered')} <small>of {sum('tickets')}</small></dd></div>
      </dl>
      {rows.length ? <div className="table-scroll"><table>
        <thead><tr><th>Time</th><th>Ticket</th><th>Name</th><th>Gate</th><th>Type</th><th>Scanned by</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.label}>
          <td>{row.method === 'PAPER' ? 'Paper list' : time(row.at)}</td>
          <th scope="row"><button type="button" className="plain" disabled={busy} aria-label={`Open ticket ${row.label}`} onClick={() => onOpen(row.reference)}>{row.label}</button></th>
          <td>{row.name}</td><td>{row.gate}</td><td>{row.ticket}</td><td>{row.staff}</td>
        </tr>)}</tbody>
      </table></div> : <p>{entries.length ? `Nobody was let in at the ${gate} gate yet.` : 'Nobody was let in yet.'}</p>}
    </section>
  </>;
}
