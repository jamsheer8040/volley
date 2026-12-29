'use client';

import { useEffect, useRef, useState } from 'react';
import type { GateDays } from '../../src/gate-list.ts';
import { ticketCategories } from '../../src/inventory.ts';
import { parseSerials, writeSerials } from '../../src/serials.ts';
import type { PrintableTicket } from '../../src/ticket-print.ts';
import { formatDate, request, RequestError, type PanelProps } from './request.ts';

type Made = { url: string; name: string; count: number; first: number; last: number; missing: string; pages: number };
const api = '/api/admin/print';
const layouts = [{ perPage: 1, title: '1 on a page', columns: 1 }, { perPage: 2, title: '2 side by side', columns: 2 }, { perPage: 4, title: '4 on a page', columns: 2 }];
const shownRows = 200;

export default function PrintPanel({ busy, run }: Pick<PanelProps, 'busy' | 'run'>) {
  const [days, setDays] = useState<GateDays>();
  const [perPage, setPerPage] = useState(4);
  const [picking, setPicking] = useState(false);
  const [date, setDate] = useState('');
  const [category, setCategory] = useState('');
  const [range, setRange] = useState({ from: '', to: '' });
  const [numbers, setNumbers] = useState('');
  const [tickets, setTickets] = useState<PrintableTicket[]>();
  const [search, setSearch] = useState('');
  const [made, setMade] = useState<Made>();

  // Right after sign-in the page is still busy, so wait for it before the first load.
  const started = useRef(false);
  useEffect(() => {
    if (busy || started.current) return;
    started.current = true;
    void run(async () => {
      const found = await request<GateDays>('/api/admin/gate-list');
      setDate(found.dates.find((day) => day >= found.today) ?? '');
      setDays(found);
    });
  }, [busy]);
  // A file made for an earlier choice must not be printed by mistake.
  useEffect(() => setMade(undefined), [perPage, picking, date, category, range, numbers]);
  useEffect(() => () => { if (made) URL.revokeObjectURL(made.url); }, [made]);

  const showList = (nextDate: string, nextCategory: string) => void run(async () => {
    setTickets((await request<{ tickets: PrintableTicket[] }>(`${api}?${new URLSearchParams({ list: '1', date: nextDate, category: nextCategory })}`)).tickets);
  });
  const filter = (nextDate: string, nextCategory: string) => {
    setDate(nextDate);
    setCategory(nextCategory);
    if (picking) showList(nextDate, nextCategory);
  };
  const chosen = new Set(parseSerials(numbers) ?? []), unreadable = parseSerials(numbers) === null;
  const choose = (serials: number[], on: boolean) => {
    const next = new Set(chosen);
    for (const serial of serials) if (on) next.add(serial); else next.delete(serial);
    setNumbers(writeSerials(next));
  };
  const inOrder = [...chosen].sort((a, b) => a - b);
  const pages = Array.from({ length: Math.ceil(inOrder.length / perPage) }, (_, index) => inOrder.slice(index * perPage, (index + 1) * perPage));
  const text = search.trim().toLowerCase();
  const matching = tickets?.filter(({ serial, name, mobile }) => !text || String(serial).includes(text) || mobile.includes(text) || name.toLowerCase().includes(text)) ?? [];

  const make = () => void run(async () => {
    setMade(undefined);
    const choice = new URLSearchParams({ perPage: String(perPage), ...(picking ? { serials: numbers } : { date, category, from: range.from.trim(), to: range.to.trim() }) });
    const response = await fetch(`${api}?${choice}`, { cache: 'no-store' });
    if (!response.ok) throw new RequestError((await response.json().catch(() => null))?.error ?? 'The file could not be made. Try again.', response.status);
    const { count, first, last, missing } = JSON.parse(response.headers.get('X-Tickets')!);
    setMade({ url: URL.createObjectURL(await response.blob()), name: `tickets-${first}-${last}.pdf`, count, first, last, missing, pages: Math.ceil(count / perPage) });
  });

  return <section className="admin-card">
    <h2>Print tickets</h2>
    <p>Makes one A4 file with paid tickets in number order. Blocked and cancelled tickets are left out. Each QR code lets one person in, so hand every ticket only to its customer.</p>
    {days && <form className="admin-form" onSubmit={(event) => { event.preventDefault(); make(); }}><fieldset disabled={busy}>
      <div className="print-layouts" role="radiogroup" aria-label="Tickets on each A4 page">{layouts.map(({ perPage: size, title, columns }) => <label key={size}>
        <span className={`print-sheet ${size === 2 ? 'is-wide' : ''}`} style={{ gridTemplateColumns: `repeat(${columns}, 1fr)` }} aria-hidden="true">
          {Array.from({ length: size }, (_, index) => <i key={index}>{index + 1}</i>)}</span>
        <span><input type="radio" name="perPage" checked={perPage === size} onChange={() => setPerPage(size)} /> {title}</span>
      </label>)}</div>
      <div className="print-modes" role="radiogroup" aria-label="Which tickets">
        <label><input type="radio" name="mode" checked={!picking} onChange={() => setPicking(false)} /><span>Auto<small>All tickets for the day and category below</small></span></label>
        <label><input type="radio" name="mode" checked={picking} onChange={() => { setPicking(true); showList(date, category); }} /><span>Manual<small>Only the ticket numbers I pick</small></span></label>
      </div>
      <div className="admin-cols">
        <label>Match day<select value={date} onChange={(event) => filter(event.target.value, category)}>
          <option value="">All match days</option>{days.dates.map((day) => <option key={day} value={day}>{formatDate(day)}</option>)}
        </select></label>
        <label>Category<select value={category} onChange={(event) => filter(date, event.target.value)}><option value="">All categories</option>{ticketCategories.map((name) => <option key={name}>{name}</option>)}</select></label>
      </div>
      {!picking && <div className="admin-cols">
        <label>From number (optional)<input inputMode="numeric" maxLength={9} value={range.from} onChange={(event) => setRange({ ...range, from: event.target.value })} /></label>
        <label>To number (optional)<input inputMode="numeric" maxLength={9} value={range.to} onChange={(event) => setRange({ ...range, to: event.target.value })} /></label>
      </div>}
      {picking && <>
        <label>Find in the list by number, name or last 4 mobile digits<input type="search" maxLength={100} value={search} onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => { if (event.key === 'Enter') event.preventDefault(); }} /></label>
        {tickets && (matching.length ? <>
          <div className="admin-links">
            <button type="button" disabled={unreadable} onClick={() => choose(matching.map(({ serial }) => serial), true)}>Tick all {matching.length}</button>
            <button type="button" onClick={() => setNumbers('')}>Clear all ticks</button>
          </div>
          <ul className="print-pick">{matching.slice(0, shownRows).map(({ serial, name, mobile, category: kind, type }) => <li key={serial}><label>
            <input type="checkbox" disabled={unreadable} checked={chosen.has(serial)} onChange={(event) => choose([serial], event.target.checked)} />
            <strong>{serial}</strong><span>{name}<small>…{mobile} · {kind}, {type}</small></span>
          </label></li>)}</ul>
          {matching.length > shownRows && <p>Showing the first {shownRows} of {matching.length}. Search to find the others.</p>}
        </> : <p>No tickets found.</p>)}
        <label>Chosen numbers{unreadable ? '' : ` (${chosen.size})`}. You can also type here<input value={numbers} placeholder="8041, 8045, 8050-8060" onChange={(event) => setNumbers(event.target.value)} /></label>
        {unreadable && <p className="admin-error">Use numbers with commas, like 8041, 8045, 8050-8060.</p>}
      </>}
      {picking && chosen.size > 0 && <div className="print-preview" aria-label="Numbers on each page">
        {pages.slice(0, 6).map((page, index) => <figure key={index}>
          <span className={`print-sheet ${perPage === 2 ? 'is-wide' : ''}`} style={{ gridTemplateColumns: `repeat(${perPage === 1 ? 1 : 2}, 1fr)`, gridTemplateRows: `repeat(${perPage === 4 ? 2 : 1}, 1fr)` }}>{page.map((serial) => <i key={serial}>{serial}</i>)}</span>
          <figcaption>Page {index + 1}</figcaption>
        </figure>)}
        {pages.length > 6 && <p>and {pages.length - 6} more {pages.length === 7 ? 'page' : 'pages'}</p>}
      </div>}
      <button type="submit" disabled={picking && !chosen.size}>{busy ? 'Please wait…' : 'Make the print file'}</button>
    </fieldset></form>}
    {made && <div className="admin-block" role="status">
      <p><strong>{made.count} {made.count === 1 ? 'ticket' : 'tickets'}</strong>, {made.first === made.last ? `number ${made.first}` : `numbers ${made.first} to ${made.last}`}, on {made.pages} A4 {made.pages === 1 ? 'page' : 'pages'}.</p>
      {made.missing && <p className="admin-error">Not printed, because there is no valid ticket: {made.missing}.</p>}
      <div className="admin-links">
        <a className="admin-download" href={made.url} target="_blank" rel="noreferrer">Open to print ↗</a>
        <a className="admin-download" href={made.url} download={made.name}>Download PDF ↓</a>
      </div>
      <p>In the print window choose A4 paper and &quot;Actual size&quot; or 100%.</p>
    </div>}
  </section>;
}
