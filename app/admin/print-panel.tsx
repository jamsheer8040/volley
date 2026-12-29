'use client';

import { useEffect, useRef, useState } from 'react';
import type { GateDays } from '../../src/gate-list.ts';
import { ticketCategories } from '../../src/inventory.ts';
import { formatDate, request, RequestError, type PanelProps } from './request.ts';

type Made = { url: string; name: string; count: number; first: number; last: number; pages: number };
const layouts = [{ perPage: 1, title: '1 on a page', columns: 1 }, { perPage: 2, title: '2 side by side', columns: 2 }, { perPage: 4, title: '4 on a page', columns: 2 }];

export default function PrintPanel({ busy, run }: Pick<PanelProps, 'busy' | 'run'>) {
  const [days, setDays] = useState<GateDays>();
  const [made, setMade] = useState<Made>();

  // Right after sign-in the page is still busy, so wait for it before the first load.
  const started = useRef(false);
  useEffect(() => {
    if (busy || started.current) return;
    started.current = true;
    void run(async () => setDays(await request<GateDays>('/api/admin/gate-list')));
  }, [busy]);
  useEffect(() => () => { if (made) URL.revokeObjectURL(made.url); }, [made]);

  const next = days?.dates.find((day) => day >= days.today) ?? '';
  return <section className="admin-card">
    <h2>Print tickets</h2>
    <p>Makes one A4 file with paid tickets in number order. Blocked and cancelled tickets are left out. Each QR code lets one person in, so hand every ticket only to its customer.</p>
    {days && <form className="admin-form" onChange={() => setMade(undefined)} onSubmit={(event) => {
      event.preventDefault();
      const form = new FormData(event.currentTarget), choice = new URLSearchParams();
      for (const name of ['perPage', 'date', 'category', 'from', 'to']) choice.set(name, String(form.get(name) ?? '').trim());
      void run(async () => {
        setMade(undefined);
        const response = await fetch('/api/admin/print?' + choice, { cache: 'no-store' });
        if (!response.ok) throw new RequestError((await response.json().catch(() => null))?.error ?? 'The file could not be made. Try again.', response.status);
        const { count, first, last } = JSON.parse(response.headers.get('X-Tickets')!);
        setMade({ url: URL.createObjectURL(await response.blob()), name: `tickets-${first}-${last}.pdf`, count, first, last, pages: Math.ceil(count / Number(choice.get('perPage'))) });
      });
    }}><fieldset disabled={busy}>
      <div className="print-layouts" role="radiogroup" aria-label="Tickets on each A4 page">{layouts.map(({ perPage, title, columns }) => <label key={perPage}>
        <span className={`print-sheet ${perPage === 2 ? 'is-wide' : ''}`} style={{ gridTemplateColumns: `repeat(${columns}, 1fr)` }} aria-hidden="true">
          {Array.from({ length: perPage }, (_, index) => <i key={index}>{index + 1}</i>)}</span>
        <span><input type="radio" name="perPage" value={perPage} defaultChecked={perPage === 4} /> {title}</span>
      </label>)}</div>
      <div className="admin-cols">
        <label>Match day<select name="date" defaultValue={next}>
          <option value="">All match days</option>{days.dates.map((day) => <option key={day} value={day}>{formatDate(day)}</option>)}
        </select></label>
        <label>Category<select name="category"><option value="">All categories</option>{ticketCategories.map((name) => <option key={name}>{name}</option>)}</select></label>
      </div>
      <div className="admin-cols">
        <label>From number (optional)<input name="from" inputMode="numeric" maxLength={9} /></label>
        <label>To number (optional)<input name="to" inputMode="numeric" maxLength={9} /></label>
      </div>
      <button type="submit">{busy ? 'Please wait…' : 'Make the print file'}</button>
    </fieldset></form>}
    {made && <div className="admin-block" role="status">
      <p><strong>{made.count} {made.count === 1 ? 'ticket' : 'tickets'}</strong>, {made.first === made.last ? `number ${made.first}` : `numbers ${made.first} to ${made.last}`}, on {made.pages} A4 {made.pages === 1 ? 'page' : 'pages'}.</p>
      <div className="admin-links">
        <a className="admin-download" href={made.url} target="_blank" rel="noreferrer">Open to print ↗</a>
        <a className="admin-download" href={made.url} download={made.name}>Download PDF ↓</a>
      </div>
      <p>In the print window choose A4 paper and &quot;Actual size&quot; or 100%.</p>
    </div>}
  </section>;
}
