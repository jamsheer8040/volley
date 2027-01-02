'use client';

import { useEffect, useRef, useState } from 'react';
import type { GateDays, GateList, GateRange, PaperResult } from '../../src/gate-list.ts';
import { ticketCategories, type Category } from '../../src/inventory.ts';
import { passNames } from '../../src/pass-names.ts';
import { withoutCode } from '../../src/serials.ts';
import { formatDate, request, type PanelProps } from './request.ts';

const api = '/api/admin/gate-list';

// For the worst case only: the scanner is down and the queue is too long to look up names. It is printed on every sheet.
function LastOption({ ranges, category }: { ranges: GateRange[]; category: Category }) {
  if (!ranges.length) return null;
  const passes = ranges.some((range) => range.passes);
  const given = ({ first, last }: GateRange) => first === last ? `${first}` : `${first} to ${last}`;
  return <div className="gate-rule">
    <h3>Last option, only when there is no time to look for the name</h3>
    <ol>
      <li>The ticket must say <strong>{category}</strong>.</li>
      {ranges.map((range) => <li key={range.code + range.passes}>{range.passes && <>{category === 'Chair' && `${passNames.ELITE} or `}{passNames.VIP}: </>}{range.code ? <>The number must start with <strong>{range.code}</strong> and end with <strong>{given(range)}</strong>.</> : <>Older tickets have only the number <strong>{given(range)}</strong>.</>}
        {range.stopped && <> Do not let in: <strong>{range.stopped}</strong>.</>}</li>)}
      <li>Write down the last 3 digits{passes && ' (4 for passes)'} of every person you let in. If the same number comes again, stop that person.</li>
    </ol>
  </div>;
}

export default function GateListPanel({ busy, run, setNotice }: PanelProps) {
  const [days, setDays] = useState<GateDays>();
  const [date, setDate] = useState('');
  const [category, setCategory] = useState<Category | 'all'>('all');
  const [list, setList] = useState<GateList>();
  const [made, setMade] = useState('');
  const [result, setResult] = useState<PaperResult>();

  const time = (at?: string) => (at ? new Date(at) : new Date()).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: days?.timeZone });
  const load = async (next: string) => {
    const found = await request<GateList>(`${api}?date=${next}`);
    setDate(next);
    setList(found);
    setMade(new Date().toISOString());
  };
  // Right after sign-in the page is still busy, so wait for it before the first load.
  const started = useRef(false);
  useEffect(() => {
    if (busy || started.current) return;
    started.current = true;
    void run(async () => {
      const found = await request<GateDays>(api);
      setDays(found);
      const first = found.dates.find((day) => day >= found.today) ?? found.dates.at(-1);
      if (first) await load(first);
    });
  }, [busy]);

  const shown = ticketCategories.filter((name) => category === 'all' || category === name)
    .map((name) => ({ name, rows: list?.rows.filter((row) => row.category === name) ?? [] }))
    // The ground has a Gallery gate and a Chair gate. VIP gets a page only when such tickets were sold.
    .filter(({ name, rows }) => name !== 'VIP' || category === name || rows.length > 0);

  return <>
    <section className="admin-card no-print">
      <h2>Gate list</h2>
      <p>Use this list only when the scanner cannot work, for example when the internet or the server is down. Print it each match morning, and again after counter sales, because later tickets are not on it.</p>
      <p>Each sheet also has a last option for a long queue. It cannot spot a made-up number, so use the scanner or the names whenever you can.</p>
      {days && !days.dates.length && <p>No match days are published yet.</p>}
      {date && <>
        <div className="admin-search">
          <label>Match day<select value={date} disabled={busy} onChange={(event) => { const next = event.target.value; setResult(undefined); void run(() => load(next)); }}>
            {days?.dates.map((day) => <option key={day} value={day}>{formatDate(day)}{day === days.today ? ' (today)' : ''}</option>)}
          </select></label>
          <label>Gate<select value={category} onChange={(event) => setCategory(event.target.value as Category | 'all')}>
            <option value="all">All, one page each</option>{ticketCategories.map((name) => <option key={name}>{name}</option>)}
          </select></label>
        </div>
        <div className="admin-links">
          <button type="button" disabled={busy} onClick={() => window.print()}>Print or save as PDF</button>
          <button type="button" disabled={busy} onClick={() => void run(async () => { await load(date); setNotice('The list is up to date.'); })}>Refresh</button>
          <a href={`${api}?date=${date}&csv`} download>Download for Excel (CSV)</a>
        </div>
      </>}
    </section>
    {list && shown.map(({ name, rows }) => <section className="admin-card gate-sheet" key={name}>
      <h2>{name} gate · {formatDate(date)}</h2>
      <p>{days?.event} · {rows.length} {rows.length === 1 ? 'ticket' : 'tickets'} · List made {time(made)}</p>
      {list && <LastOption category={name} ranges={list.ranges.filter((range) => !range.passes || rows.some(({ pass }) => pass))} />}
      <p>Match the number, name and last 4 digits of the mobile number, then tick. If it is already ticked, do not let the person in.</p>
      {rows.length > 0 && <div className="table-scroll"><table>
        <thead><tr><th>In</th><th>Number</th><th>Name</th><th>Mobile</th><th>Ticket</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.serial}>
          <td><span className="tick-box">{row.enteredAt ? '✓' : ''}</span></td><th scope="row">{row.label}</th><td>{row.name}</td><td>…{row.mobile}</td>
          <td>{row.pass ? passNames[row.pass] : row.type === 'daily' ? 'Daily' : 'Season'}{row.enteredAt && (row.pass === 'VIP' ? ' · already used' : ' · already in')}</td>
        </tr>)}</tbody>
      </table></div>}
    </section>)}
    {date && days && date <= days.today && <section className="admin-card no-print">
      <h2>Save entries from paper</h2>
      <p>When scanning works again, enter the numbers ticked by hand for {formatDate(date)}. Until then those tickets would still scan as unused.</p>
      <form className="admin-form" onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const serials = (withoutCode(String(new FormData(form).get('serials'))).match(/\d+/g) ?? []).map(Number);
        void run(async () => {
          setResult(undefined);
          const saved = await request<PaperResult>(api, 'POST', { date, serials });
          setResult(saved);
          form.reset();
          await load(date);
        });
      }}><fieldset disabled={busy}>
        <label>Ticked numbers, with a space or comma between them. The last 3 digits are enough, or all 4 for passes like 2001<textarea name="serials" rows={4} inputMode="numeric" placeholder="136, 137, 140" required /></label>
        <button type="submit">Save entries</button>
      </fieldset></form>
      {result && <div role="status">
        <p><strong>{result.saved.length} saved.</strong>{result.already.length > 0 && ` Already entered before: ${result.already.join(', ')}.`}</p>
        {result.refused.length > 0 && <ul className="paper-refused">{result.refused.map(({ serial, reason }) => <li key={serial}><strong>{serial}</strong> not saved. {reason}.</li>)}</ul>}
      </div>}
    </section>}
  </>;
}
