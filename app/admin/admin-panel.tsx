'use client';

import { useEffect, useState, type FormEvent, type ReactNode } from 'react';
import type { EventInfo } from '../../src/events.ts';
import type { TicketNumbers } from '../../src/ticket-numbers.ts';
import { ticketCategories, type Category } from '../../src/inventory.ts';
import AgentsPanel from './agents-panel';
import BackupPanel from './backup-panel';
import BookingsPanel from './bookings-panel';
import DayChanges, { type MatchDay } from './day-changes';
import EventPanel from './event-panel';
import GateListPanel from './gate-list-panel';
import PassesPanel from './passes-panel';
import ScannedPanel from './scanned-panel';
import IssuePanel from './issue-panel';
import PaymentSettingsPanel from './payment-settings-panel';
import { formatDate, request, RequestError } from './request.ts';
import PrintPanel from './print-panel';
import StaffPanel from './staff-panel';
import TicketListPanel from './ticket-list-panel';

type Tournament = { id: number; name: string; venue: string; time_zone: string; start_date: string; end_date: string };

type SeasonRow = { category: Category; pricePaise: number; salesOpen: number | boolean };
type DailyRow = Omit<SeasonRow, 'pricePaise'> & { pricePaise: number | null; date: string; capacity: number; printedReserved: number };
type AdminData = { tournament: Tournament | null; days: MatchDay[]; daily: DailyRow[]; season: SeasonRow[]; dailyTickets: boolean; directSales: boolean; manualCode: boolean; live: EventInfo | null; real: EventInfo | null; numbers: TicketNumbers | null };
type Role = 'SUPER_ADMIN' | 'ADMIN' | 'SCANNER' | 'ISSUER';
const isAdmin = (role?: Role) => role === 'ADMIN' || role === 'SUPER_ADMIN';
const staffApi = '/api/staff/session';
const adminApi = '/api/admin';
const tabs = { bookings: 'Bookings', issue: 'Issue tickets', print: 'Print tickets', gateList: 'Gate list', scanned: 'Scanned tickets', agents: 'Agents', passes: 'Free passes', staff: 'Staff accounts', payments: 'Payment settings', setup: 'Tournament setup' };
type Tab = keyof typeof tabs;

async function loadAdmin(event: 'live' | 'real' = 'live'): Promise<AdminData> {
  const of = '?event=' + event;
  const [{ tournament, live, real }, { days }, { daily, season, dailyTickets, directSales }, { manualCode }, { numbers }] = await Promise.all([
    request<{ tournament: Tournament | null; live: EventInfo | null; real: EventInfo | null }>(adminApi + '/tournament' + of),
    request<{ days: MatchDay[] }>(adminApi + '/match-days' + of),
    request<{ daily: DailyRow[]; season: SeasonRow[]; dailyTickets: boolean; directSales: boolean }>(adminApi + '/inventory' + of),
    request<{ manualCode: boolean }>(adminApi + '/gate'),
    request<{ numbers: TicketNumbers | null }>(adminApi + '/ticket-numbers' + of),
  ]);
  return { tournament, days, daily, season, dailyTickets, directSales, manualCode, live, real, numbers };
}

type Submit = (event: FormEvent<HTMLFormElement>, action: (form: FormData) => Promise<void>, message?: string) => void;
const toPaise = (entry: FormDataEntryValue | null) => Math.round(Number(entry) * 100);

function Panel({ title, children }: { title: string; children: ReactNode }) {
  return <section className="admin-card"><h2>{title}</h2>{children}</section>;
}

// Without "selling", a day keeps only its seats. Its saved price and sales choice come back when daily tickets are turned on.
function InventoryForm({ event: eventId, category, date, row, busy, submit, selling = true }: {
  event: number;
  category: Category; date?: string; row?: DailyRow | SeasonRow; busy: boolean; submit: Submit; selling?: boolean;
}) {
  const daily = row && 'capacity' in row ? row : undefined;
  return (
    <form className="inventory-form" onSubmit={(event) => submit(event, async (form) => {
      const product = selling ? { category, pricePaise: toPaise(form.get('price')), salesOpen: form.has('open') }
        : { category, pricePaise: row?.pricePaise ?? null, salesOpen: Boolean(row?.salesOpen) };
      await request(adminApi + '/inventory?event=' + eventId, 'PUT', date ? {
        ...product, type: 'daily', date, capacity: Number(form.get('capacity')),
        printedReserved: Number(form.get('printed')),
      } : { ...product, type: 'season' });
    }, date ? `${category} inventory saved for ${formatDate(date)}.` : `${category} season pass saved.`)}>
      <fieldset disabled={busy}>
        <legend>{category}</legend>
        <div className="inventory-fields">
          {selling && <label>Price (₹)<input name="price" type="number" min="0.01" max="42949672.95" step="0.01" required defaultValue={row?.pricePaise ? row.pricePaise / 100 : ''} /></label>}
          {date && <>
            <label>Total capacity<input name="capacity" type="number" min="0" max="4294967295" step="1" required defaultValue={daily?.capacity ?? ''} /></label>
            <label>Printed allocation<input name="printed" type="number" min="0" max="4294967295" step="1" required defaultValue={daily?.printedReserved ?? 0} /></label>
          </>}
        </div>
        <div className="admin-actions">
          {selling && <label className="admin-check"><input name="open" type="checkbox" defaultChecked={Boolean(row?.salesOpen)} /> Online sales open</label>}
          <button type="submit">Save {category}</button>
        </div>
      </fieldset>
    </form>
  );
}

export default function AdminPanel({ configured }: { configured: boolean }) {
  const [role, setRole] = useState<Role>();
  const [checking, setChecking] = useState(configured);
  const [busy, setBusy] = useState(false);
  const [data, setData] = useState<AdminData>();
  const [date, setDate] = useState('');
  const [tab, setTab] = useState<Tab>('bookings');
  const [choice, setChoice] = useState<'live' | 'real'>('live');
  const [opened, setOpened] = useState<string>();
  const [listing, setListing] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');

  useEffect(() => {
    if (!configured) return;
    let active = true;
    request<{ role: Role }>(staffApi).then(async ({ role: staffRole }) => {
      if (!active) return;
      setRole(staffRole);
      if (isAdmin(staffRole)) {
        const current = await loadAdmin();
        if (active) setData(current);
      }
    }).catch((failure) => {
      if (!active) return;
      if (failure instanceof RequestError && failure.status === 401) setRole(undefined);
      else setError(failure instanceof Error ? failure.message : 'Unable to load the admin panel.');
    }).finally(() => { if (active) setChecking(false); });
    return () => { active = false; };
  }, [configured]);

  async function run(action: () => Promise<void>) {
    if (busy) return;
    setError('');
    setNotice('');
    setBusy(true);
    try {
      await action();
    } catch (failure) {
      if (role && failure instanceof RequestError && failure.status === 401) {
        setRole(undefined);
        setData(undefined);
      }
      setError(failure instanceof Error ? failure.message : 'Unable to complete the request.');
    } finally {
      setBusy(false);
    }
  }

  const submit: Submit = (event, action, message) => {
    event.preventDefault();
    const form = event.currentTarget;
    const values = new FormData(form);
    void run(async () => {
      await action(values);
      if (message) {
        setNotice(message);
        setData(await loadAdmin(choice));
      }
    });
  };

  const usableDays = data?.days.filter((day) => day.status !== 'CANCELLED') ?? [];
  const activeDay = usableDays.find((day) => day.date === date) ?? usableDays[0];

  const show = (key: Tab, reference?: string) => { setTab(key); setOpened(reference); setListing(false); setError(''); setNotice(''); };
  const sections: Tab[] = role === 'ISSUER' ? ['bookings', 'issue'] : isAdmin(role) && data?.tournament ? Object.keys(tabs) as Tab[] : [];
  const sales = <>
    {tab === 'bookings' && isAdmin(role) && <div className="admin-events no-print" role="group" aria-label="What to show">
      {[false, true].map((tickets) => <button key={String(tickets)} type="button" aria-pressed={listing === tickets} disabled={busy} onClick={() => { show('bookings'); setListing(tickets); }}>{tickets ? 'Ticket list' : 'Bookings'}</button>)}
    </div>}
    {tab === 'bookings' && (listing ? <TicketListPanel busy={busy} run={run} setNotice={setNotice} onOpen={(reference) => show('bookings', reference)} />
      : <BookingsPanel busy={busy} run={run} setNotice={setNotice} admin={isAdmin(role)} initial={opened} />)}
    {tab === 'issue' && <IssuePanel busy={busy} run={run} onIssued={(reference) => show('bookings', reference)} />}
  </>;

  return (
    <main className="admin-shell">
      <header className="admin-side">
        <div><p className="eyebrow">Finser App</p><h1>Tournament admin</h1></div>
        {sections.length > 0 && <nav className="admin-tabs" aria-label="Admin sections">{sections.map((key) =>
          <button key={key} type="button" aria-pressed={tab === key} disabled={busy} onClick={() => show(key)}>{tabs[key]}</button>)}
        </nav>}
        <div className="admin-links">
          <a href="/">Public ticket page ↗</a>
          {role !== 'ISSUER' && <a href="/scan">Gate scanner ↗</a>}
          {role && <button type="button" disabled={busy} onClick={() => void run(async () => {
            await request(staffApi, 'DELETE');
            setRole(undefined); setData(undefined); setDate(''); setChoice('live'); show('bookings');
          })}>Sign out</button>}
        </div>
      </header>
      <div className="admin-main">
      {error && <p role="alert" className="admin-error">{error}</p>}
      {notice && <p role="status" className="admin-notice">{notice}</p>}
      {!configured ? (
        <Panel title="Admin setup required"><p>Configure the database connection and application origin, run the migrations, and create an admin account to sign in.</p></Panel>
      ) : checking ? <p role="status">Checking your session…</p> : !role ? (
        <Panel title="Admin sign-in">
          <form className="admin-form" onSubmit={(event) => submit(event, async (form) => {
            const { role: staffRole } = await request<{ role: Role }>(staffApi, 'POST', {
              email: form.get('email'), password: form.get('password'),
            });
            setRole(staffRole);
            if (isAdmin(staffRole)) setData(await loadAdmin());
          })}>
            <fieldset disabled={busy}>
              <label>Email address<input name="email" type="email" autoComplete="username" required /></label>
              <label>Password<input name="password" type="password" autoComplete="current-password" required /></label>
              <button type="submit">{busy ? 'Signing in…' : 'Sign in'}</button>
            </fieldset>
          </form>
        </Panel>
      ) : role === 'ISSUER' ? sales : !isAdmin(role) ? (
        <Panel title="Admin account required"><p>This account has scanner access. Sign out and use a tournament admin account.</p></Panel>
      ) : !data ? (
        <Panel title="Tournament settings"><button type="button" disabled={busy} onClick={() => void run(async () => setData(await loadAdmin()))}>Load settings</button></Panel>
      ) : !data.tournament ? (
        <Panel title="Create the tournament">
          <form className="admin-form" onSubmit={(event) => submit(event, async (form) => {
            await request(adminApi + '/tournament', 'POST', {
              name: form.get('name'), venue: form.get('venue'), timeZone: form.get('timeZone'),
              startDate: form.get('startDate'), endDate: form.get('endDate'),
            });
          }, 'Tournament created.')}>
            <fieldset disabled={busy}>
              <label>Tournament name<input name="name" maxLength={160} required /></label>
              <label>Venue<input name="venue" maxLength={200} required /></label>
              <label>Tournament time zone<input name="timeZone" maxLength={100} defaultValue="Asia/Kolkata" required /></label>
              <div className="admin-cols">
                <label>Start date<input name="startDate" type="date" required /></label>
                <label>End date<input name="endDate" type="date" required /></label>
              </div>
              <button type="submit">Create tournament</button>
            </fieldset>
          </form>
        </Panel>
      ) : (
        <>
          {data.live?.kind === 'TEST' && <p className="admin-test" role="note"><strong>Test event is live.</strong> Customers see {data.live.name}, and tickets issued now are test tickets. {data.real && <button type="button" className="plain" onClick={() => show('setup')}>Open Tournament setup</button>}</p>}
          {sales}
          {(tab === 'setup' || tab === 'payments') && data.live && data.real && data.live.id !== data.real.id && <div className="admin-events" role="group" aria-label="Event to edit">
            <span>You are editing</span>
            {([['live', data.live], ['real', data.real]] as const).map(([key, event]) => <button key={key} type="button" aria-pressed={choice === key} disabled={busy}
              onClick={() => void run(async () => { const next = await loadAdmin(key); setDate(''); setChoice(key); setData(next); })}>{event.name}<small>{key === 'live' ? 'On the website now' : 'Hidden until you switch'}</small></button>)}
          </div>}
          {tab === 'payments' && <PaymentSettingsPanel key={data.tournament.id} event={data.tournament.id} live={choice === 'live'} busy={busy} run={run} setNotice={setNotice} />}
          {tab === 'print' && <PrintPanel busy={busy} run={run} />}
          {tab === 'gateList' && <GateListPanel busy={busy} run={run} setNotice={setNotice} />}
          {tab === 'scanned' && <ScannedPanel busy={busy} run={run} setNotice={setNotice} onOpen={(reference) => show('bookings', reference)} />}
          {tab === 'agents' && <AgentsPanel busy={busy} run={run} setNotice={setNotice} onOpen={(reference) => show('bookings', reference)} />}
          {tab === 'passes' && <PassesPanel busy={busy} run={run} setNotice={setNotice} onOpen={(reference) => show('bookings', reference)} />}
          {tab === 'staff' && <StaffPanel busy={busy} run={run} setNotice={setNotice} />}
          {tab === 'setup' && <>
          {data.live && <EventPanel live={data.live} real={data.real} superAdmin={role === 'SUPER_ADMIN'} busy={busy} run={run} setNotice={setNotice}
            onChanged={async () => { setChoice('live'); setDate(''); setData(await loadAdmin()); }} />}
          {role === 'SUPER_ADMIN' && <BackupPanel busy={busy} run={run} setNotice={setNotice} />}
          <Panel title={data.tournament.name}>
            <p>{data.tournament.venue} · {formatDate(data.tournament.start_date)} – {formatDate(data.tournament.end_date)} · {data.tournament.time_zone}</p>
          </Panel>
          {choice === 'live' && <Panel title="Gate scanner">
            <p>Manual codes are <strong>{data.manualCode ? 'on' : 'off'}</strong>. Turn them on only if QR scanning is failing at the gate. The change applies to every scanner straight away.</p>
            <button type="button" disabled={busy} onClick={() => void run(async () => {
              await request(adminApi + '/gate', 'PUT', { manualCode: !data.manualCode });
              setNotice(`Manual codes are now ${data.manualCode ? 'off' : 'on'}.`);
              setData(await loadAdmin());
            })}>Turn manual codes {data.manualCode ? 'off' : 'on'}</button>
          </Panel>}
          <Panel title="Selling by us">
            <p>Selling by us is <strong>{data.directSales ? 'on' : 'off'}</strong>. {data.directSales ? 'Staff can also sell a ticket to a customer who has no coupon.' : 'Staff can only give QR tickets for printed coupons. Orders from the website still work.'}</p>
            <button type="button" disabled={busy} onClick={() => void run(async () => {
              await request(adminApi + '/inventory?event=' + data.tournament!.id, 'PATCH', { directSales: !data.directSales });
              setNotice(`Selling by us is now ${data.directSales ? 'off' : 'on'}.`);
              setData(await loadAdmin(choice));
            })}>Turn selling by us {data.directSales ? 'off' : 'on'}</button>
          </Panel>
          {data.numbers && <Panel title="Ticket numbers">
            {data.numbers.code ? <p>Every ticket number starts with <strong>{data.numbers.code}</strong>. The next ticket gets <strong>{data.numbers.code}{data.numbers.next}</strong>. {data.numbers.last! - data.numbers.next + 1} numbers are left.</p>
              : <p>The next ticket gets number <strong>{data.numbers.next}</strong>. Add a secret code, so gate staff can recognise a real ticket when the internet is down.</p>}
            <form className="admin-form" key={JSON.stringify(data.numbers)} onSubmit={(event) => submit(event, async (form) => {
              await request(adminApi + '/ticket-numbers?event=' + data.tournament!.id, 'PUT', { code: form.get('code'), first: Number(form.get('first') ?? data.numbers!.first), last: Number(form.get('last')) });
            }, 'Ticket numbers saved.')}><fieldset disabled={busy}>
              <div className="admin-cols">
                <label>Secret code, ends with a letter<input name="code" required maxLength={12} autoComplete="off" defaultValue={data.numbers.code} /></label>
                <label>First number<input name="first" type="number" min={100} max={999} required disabled={data.numbers.given > 0} defaultValue={data.numbers.code ? data.numbers.first : ''} /></label>
                <label>Last number<input name="last" type="number" min={100} max={999} required defaultValue={data.numbers.last ?? ''} /></label>
              </div>
              <button type="submit">Save ticket numbers</button>
            </fieldset></form>
            <p>Changes are for new tickets. Tickets already given keep their number, and every QR code still works.</p>
          </Panel>}
          <Panel title="Match days">
            {data.days.length ? <ul className="admin-days">
              {data.days.map((day) => <li key={day.date}>
                <div><strong>{formatDate(day.date)}</strong><span>{day.gateOpen?.slice(0, 5) ?? 'Opening not set'} · {day.gateClose?.slice(0, 5) ?? 'Closing not set'}</span>
                  {day.note && <span>{day.status !== 'CANCELLED' && day.previousDate && `Moved from ${formatDate(day.previousDate)}. `}{day.note}</span>}</div>
                <div className="admin-actions"><span className="admin-badge">{day.status.toLowerCase()}</span>
                  {day.status === 'DRAFT' && <button type="button" disabled={busy} onClick={() => void run(async () => {
                    await request(adminApi + '/match-days?event=' + data.tournament!.id, 'PATCH', { date: day.date, publish: true });
                    setNotice(`${formatDate(day.date)} published.`);
                    setData(await loadAdmin(choice));
                  })}>Publish {formatDate(day.date)}</button>}
                </div>
                <DayChanges event={data.tournament!.id} day={day} days={data.days} busy={busy} run={run} setNotice={setNotice} reload={async () => setData(await loadAdmin(choice))} />
              </li>)}
            </ul> : <p>No match days yet.</p>}
            <form className="admin-form" onSubmit={(event) => {
              const formElement = event.currentTarget;
              submit(event, async (form) => {
                const newDate = String(form.get('date'));
                await request(adminApi + '/match-days?event=' + data.tournament!.id, 'POST', {
                  date: newDate, gateOpen: form.get('gateOpen') || null,
                  gateClose: form.get('gateClose') || null, publish: form.has('publish'),
                });
                setDate(newDate);
                formElement.reset();
              }, 'Match day added.');
            }}>
              <fieldset disabled={busy}>
                <div className="admin-cols">
                  <label>Match date<input name="date" type="date" required min={data.tournament.start_date} max={data.tournament.end_date} /></label>
                  <label>Gate opens<input name="gateOpen" type="time" /></label>
                  <label>Gate closes<input name="gateClose" type="time" /></label>
                </div>
                <label className="admin-check"><input name="publish" type="checkbox" /> Publish immediately</label>
                <button type="submit">Add match day</button>
              </fieldset>
            </form>
          </Panel>
          <Panel title="Daily ticket inventory">
            <p>Daily tickets are <strong>{data.dailyTickets ? 'on' : 'off'}</strong>. {data.dailyTickets ? 'Customers and staff can choose between a daily and a season ticket.' : 'Only season tickets are sold, and nobody is asked for the ticket type. Season tickets still use the seats of every day, so set the seats below.'}</p>
            <button type="button" disabled={busy} onClick={() => void run(async () => {
              await request(adminApi + '/inventory?event=' + data.tournament!.id, 'PATCH', { dailyTickets: !data.dailyTickets });
              setNotice(`Daily tickets are now ${data.dailyTickets ? 'off' : 'on'}.`);
              setData(await loadAdmin(choice));
            })}>Turn daily tickets {data.dailyTickets ? 'off' : 'on'}</button>
            {activeDay ? <>
              <label className="admin-date">Match day<select value={activeDay.date} disabled={busy} onChange={(event) => setDate(event.target.value)}>
                {usableDays.map((day) => <option key={day.date} value={day.date}>{formatDate(day.date)}</option>)}
              </select></label>
              <div className="admin-grid">{ticketCategories.map((category) =>
                <InventoryForm key={choice + activeDay.date + category + data.dailyTickets} selling={data.dailyTickets} event={data.tournament!.id} date={activeDay.date} category={category} busy={busy} submit={submit}
                  row={data.daily.find((row) => row.date === activeDay.date && row.category === category)} />)}
              </div>
            </> : <p>Add a match day to set its seats.</p>}
          </Panel>
          <Panel title="Season pass inventory">
            <p>Season pass availability uses the lowest remaining capacity across covered match days.</p>
            <div className="admin-grid">{ticketCategories.map((category) =>
              <InventoryForm key={choice + category} event={data.tournament!.id} category={category} busy={busy} submit={submit}
                row={data.season.find((row) => row.category === category)} />)}
            </div>
          </Panel>
          </>}
        </>
      )}
      </div>
    </main>
  );
}
