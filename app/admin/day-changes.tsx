'use client';

import { useState, type FormEvent } from 'react';
import type { DayCustomer } from '../../src/day-changes.ts';
import { whatsappLink } from '../../src/whatsapp.ts';
import { formatDate, request, type PanelProps } from './request.ts';

export type MatchDay = {
  date: string; gateOpen: string | null; gateClose: string | null; status: 'DRAFT' | 'PUBLISHED' | 'CANCELLED';
  note: string | null; previousDate: string | null;
};
type Props = PanelProps & { event: number; day: MatchDay; days: MatchDay[]; reload: () => Promise<void> };
const count = (number: number, name: string) => `${number} ${name}${number === 1 ? '' : 's'}`;
const total = (customers: DayCustomer[], type: DayCustomer['type']) =>
  customers.filter((row) => row.paid && row.type === type).reduce((sum, { quantity }) => sum + quantity, 0);

function message(day: MatchDay, { name, reference, type, date, paid }: DayCustomer) {
  const now = formatDate(date), old = formatDate(day.status === 'CANCELLED' ? day.date : day.previousDate ?? day.date);
  const moved = now !== old;
  return `Hello ${name}, about your volleyball ${paid ? (type === 'daily' ? 'ticket' : 'season pass') : 'order'} ${reference}. `
    + (moved ? `The match day on ${old} has changed. It is now ${now}. ` : day.status === 'CANCELLED' ? `The match day on ${old} is cancelled. ` : `There is a change to the match day on ${now}. `)
    + `${day.note} `
    + (!paid ? 'Please tell us if you still want this order.' : moved ? `Your same QR code works on ${now}. You do not need a new ticket.`
      : day.status === 'CANCELLED' ? 'Your pass still works on all its other match days.' : 'Your same QR code still works.');
}

export default function DayChanges({ event: eventId, day, days, busy, run, setNotice, reload }: Props) {
  const api = '/api/admin/match-days/change?event=' + eventId;
  const [customers, setCustomers] = useState<DayCustomer[]>();
  const [telling, setTelling] = useState(false);
  const [action, setAction] = useState<'move' | 'cancel'>('move');
  const load = async () => setCustomers((await request<{ customers: DayCustomer[] }>(`${api}&date=${day.date}`)).customers);
  const show = (messages: boolean) => void run(async () => { await load(); setTelling(messages); });
  const cancelled = day.status === 'CANCELLED';
  const name = formatDate(day.date);

  if (!customers) {
    return (
      <div className="admin-actions">
        {!cancelled && <button type="button" className="plain" disabled={busy} onClick={() => show(false)}>Reschedule or cancel</button>}
        {day.note && <button type="button" className="plain" disabled={busy} onClick={() => show(true)}>Tell customers</button>}
      </div>
    );
  }

  const daily = total(customers, 'daily'), season = total(customers, 'season'), drafts = customers.filter(({ paid }) => !paid).length;
  const others = days.filter(({ date, status }) => date !== day.date && status === 'PUBLISHED');
  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    if (action === 'cancel' && !window.confirm(`Cancel ${name}? This cannot be undone.`)) return;
    void run(async () => {
      const result = await request<{ date?: string; moved?: number }>(api, 'POST', { action, date: day.date,
        newDate: form.get('newDate'), gateOpen: form.get('gateOpen'), gateClose: form.get('gateClose'), replacement: form.get('replacement'), note: form.get('note'), reentry: form.has('reentry'),
      });
      await reload();
      setCustomers(undefined);
      setNotice(action === 'cancel' ? `${name} is cancelled. ${count(result.moved ?? 0, 'ticket')} moved. Now use "Tell customers" on that day.`
        : result.date === day.date ? `${name} is updated. Now use "Tell customers" on that day.`
          : `${name} moved to ${formatDate(result.date!)}. Tickets already sold now work on the new date. Now use "Tell customers" on that day.`);
    });
  };

  return (
    <div className="day-changes">
      <button type="button" className="plain" onClick={() => setCustomers(undefined)}>Close</button>
      <p>{count(daily, 'unused daily ticket')}, {season} season {season === 1 ? 'pass' : 'passes'}{drafts > 0 && ` and ${count(drafts, 'unpaid WhatsApp draft')}`} {cancelled ? 'were affected.' : 'for this day.'}</p>
      {!telling && <form className="admin-form" onSubmit={submit}><fieldset disabled={busy}>
        <label className="admin-check"><input type="radio" checked={action === 'move'} onChange={() => setAction('move')} /> Move this match day to another date or time</label>
        <label className="admin-check"><input type="radio" checked={action === 'cancel'} onChange={() => setAction('cancel')} /> Cancel it and use another match day</label>
        {action === 'move' ? <>
          <div className="admin-cols">
            <label>New date<input name="newDate" type="date" required defaultValue={day.date} /></label>
            <label>Gate opens<input name="gateOpen" type="time" defaultValue={day.gateOpen?.slice(0, 5) ?? ''} /></label>
            <label>Gate closes<input name="gateClose" type="time" defaultValue={day.gateClose?.slice(0, 5) ?? ''} /></label>
          </div>
          <p>All tickets and season passes for {name} follow to the new date with the same QR codes. They stop working on the old date.</p>
        </> : <>
          <label>Move its tickets to<select name="replacement" defaultValue="">
            <option value="">No tickets to move</option>
            {others.map(({ date }) => <option key={date} value={date}>{formatDate(date)}</option>)}
          </select></label>
          <p>Unused daily tickets move to that day with the same QR codes, if it has enough places. Season passes keep their other match days.</p>
        </>}
        <label>Note for customers<input name="note" minLength={3} maxLength={200} required placeholder="Rain. The ground is not playable." /></label>
        <label className="admin-check"><input name="reentry" type="checkbox" defaultChecked /> Let people who already entered come in again on the new date</label>
        <p>Turn this off only if the matches on this day were finished.</p>
        <button type="submit">{action === 'move' ? 'Save the new schedule' : `Cancel ${name}`}</button>
      </fieldset></form>}
      {telling && <>
        <h3>Tell customers</h3>
        <p>{customers.filter(({ told }) => told).length} of {customers.length} messages opened. Press send in WhatsApp each time.</p>
        <ul className="admin-days">{customers.map((customer) => <li key={customer.reference}>
          <div><strong>{customer.name}</strong><span>{customer.reference} · {customer.mobile} · {customer.quantity} × {customer.category} {customer.type === 'daily' ? 'daily' : 'season'}{!customer.paid && ' · unpaid draft'}</span></div>
          <a className="admin-link" href={whatsappLink(customer.mobile, message(day, customer))} target="_blank" rel="noreferrer" onClick={() => {
            setCustomers((rows) => rows?.map((row) => row.reference === customer.reference ? { ...row, told: true } : row));
            void request(api, 'POST', { action: 'told', date: day.date, reference: customer.reference }).catch(() => setNotice('The message opened, but it could not be marked in the list.'));
          }}>{customer.told ? '✓ Opened. Open again ↗' : 'Open WhatsApp message ↗'}</a>
        </li>)}</ul>
      </>}
    </div>
  );
}
