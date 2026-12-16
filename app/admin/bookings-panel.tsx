'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { BookingDetail, BookingSummary } from '../../src/office.ts';
import { formatDate, request, type PanelProps } from './request.ts';

type Found = { bookings: BookingSummary[]; more: boolean; problems: number };
const api = '/api/admin/bookings';
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const statuses = { PAID: 'Paid', PENDING_PAYMENT: 'Waiting for payment', PAYMENT_EXCEPTION: 'No tickets issued', EXPIRED: 'Expired, not paid' };
const issues: Record<string, string> = {
  AMOUNT_MISMATCH: 'The amount paid does not match the booking. No tickets were issued for it.',
  SOLD_OUT: 'Paid after the reservation ended and the category had sold out. No tickets were issued.',
  DATE_PASSED: 'Paid after a match day on the booking was no longer available. No tickets were issued.',
  EXTRA_CHARGE: 'The customer was charged again for this booking. No extra tickets were issued.',
};
const actions: Record<string, string> = {
  ticket_link_opened: 'Opened the ticket link to resend', ticket_blocked: 'Blocked', ticket_unblocked: 'Unblocked',
  payment_problem_settled: 'Settled a payment problem',
};
const product = ({ quantity, category, type }: BookingSummary) => `${quantity} × ${category} ${type === 'daily' ? 'daily ticket' : 'season pass'}`;
const ticketNumber = (reference: string, sequence: number) => `${reference}-${String(sequence).padStart(2, '0')}`;

// WhatsApp needs a country code. Ten-digit numbers are taken as Indian.
function whatsappNumber(mobile: string) {
  const digits = mobile.replace(/\D/g, '');
  if (mobile.startsWith('+')) return digits;
  const local = digits.replace(/^0+/, '');
  return local.length === 10 ? '91' + local : local;
}

function ReasonForm({ label, button, busy, onSubmit }: { label: string; button: string; busy: boolean; onSubmit: (reason: string) => void }) {
  return (
    <details className="reason">
      <summary>{button}</summary>
      <form onSubmit={(event: FormEvent<HTMLFormElement>) => {
        event.preventDefault();
        onSubmit(String(new FormData(event.currentTarget).get('reason')));
      }}>
        <label>{label}<input name="reason" required minLength={3} maxLength={500} /></label>
        <button type="submit" disabled={busy}>{button}</button>
      </form>
    </details>
  );
}

export default function BookingsPanel({ busy, run, setNotice }: PanelProps) {
  const [search, setSearch] = useState('');
  const [problemsOnly, setProblemsOnly] = useState(false);
  const [found, setFound] = useState<Found>();
  const [booking, setBooking] = useState<BookingDetail>();
  const [link, setLink] = useState('');

  const find = async (problems: boolean) => {
    setFound(await request<Found>(api, 'POST', { search, problemsOnly: problems }));
    setProblemsOnly(problems);
  };
  const open = async (reference: string) => setBooking((await request<{ booking: BookingDetail }>(`${api}/${reference}`)).booking);
  // Right after sign-in the page is still busy, so wait for it before the first load.
  const started = useRef(false);
  useEffect(() => {
    if (busy || started.current) return;
    started.current = true;
    void run(() => find(false));
  }, [busy]);

  if (!booking) {
    return (
      <section className="admin-card">
        <h2>Bookings</h2>
        <form className="admin-search" role="search" onSubmit={(event) => { event.preventDefault(); void run(() => find(problemsOnly)); }}>
          <label>Reference, ticket number, name, email or mobile
            <input type="search" maxLength={254} value={search} onChange={(event) => setSearch(event.target.value)} /></label>
          <button type="submit" disabled={busy}>Search</button>
        </form>
        <div className="admin-actions">
          <label className="admin-check"><input type="checkbox" checked={problemsOnly} disabled={busy}
            onChange={(event) => { const { checked } = event.target; void run(() => find(checked)); }} />
            Only payment problems to settle{found ? ` (${found.problems})` : ''}</label>
          <a className="admin-link" href={api + '/export'} download>Download bookings (CSV)</a>
        </div>
        {found && (found.bookings.length ? <ul className="booking-list">
          {found.bookings.map((row) => <li key={row.reference}>
            <button type="button" disabled={busy} onClick={() => void run(async () => { setLink(''); await open(row.reference); })}>
              <span><strong>{row.name}</strong><small>{row.reference} · {row.mobile}</small></span>
              <span>{product(row)}<small>{money.format(row.amountPaise / 100)}{row.test ? ' · test' : ''}</small></span>
              <span className={`admin-badge ${row.problems ? 'is-bad' : ''}`}>{row.problems ? 'Payment problem' : statuses[row.status]}</span>
            </button>
          </li>)}
        </ul> : <p>No bookings found.</p>)}
        {found?.more && <p>Showing the latest {found.bookings.length}. Search for a name or mobile number to narrow the list.</p>}
      </section>
    );
  }

  const time = (value: string) => new Date(value).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: booking.timeZone });
  const act = (body: object, message: string) => void run(async () => {
    await request(`${api}/${booking.reference}`, 'POST', body);
    setNotice(message);
    await open(booking.reference);
  });
  const valid = booking.tickets.filter(({ status }) => status === 'VALID').length;
  const refunded = valid > 0 && booking.payments.some(({ status, issue }) => status === 'refunded' && !issue);
  const message = `Hello ${booking.name}, here are your volleyball tickets for booking ${booking.reference}. Keep this link private: ${link}`;
  return (
    <section className="admin-card booking-detail">
      <button type="button" className="plain" disabled={busy} onClick={() => { setBooking(undefined); setLink(''); void run(() => find(problemsOnly)); }}>← Back to bookings</button>
      <h2>{booking.reference}</h2>
      <p><span className={`admin-badge ${booking.status === 'PAYMENT_EXCEPTION' ? 'is-bad' : ''}`}>{statuses[booking.status]}</span>{booking.test && ' Test booking, not valid for entry'}</p>
      <dl>
        <div><dt>Name</dt><dd>{booking.name}</dd></div>
        <div><dt>Mobile</dt><dd>{booking.mobile}</dd></div>
        <div><dt>Email</dt><dd>{booking.email}</dd></div>
        <div><dt>Tickets</dt><dd>{product(booking)}</dd></div>
        <div><dt>Match days</dt><dd>{booking.dates.map(formatDate).join(', ')}</dd></div>
        <div><dt>Total</dt><dd>{money.format(booking.amountPaise / 100)}</dd></div>
        <div><dt>Booked</dt><dd>{time(booking.createdAt)}</dd></div>
      </dl>

      {booking.status === 'PAID' && valid > 0 && <div className="admin-block">
        <h3>Send the tickets again</h3>
        {!link ? <>
          <p>Check that you are speaking to the customer first. Anyone with the link can use the tickets.</p>
          <button type="button" disabled={busy} onClick={() => void run(async () => {
            const result = await request<{ link: string }>(`${api}/${booking.reference}`, 'POST', { action: 'link' });
            setLink(result.link);
            await open(booking.reference);
          })}>Get the ticket link</button>
        </> : <>
          <p>The same tickets and codes, nothing new is created. Your own WhatsApp or email app opens with the message ready to send.</p>
          <input readOnly aria-label="Ticket link" value={link} onFocus={(event) => event.target.select()} />
          <div className="admin-links">
            <button type="button" onClick={() => void run(async () => { await navigator.clipboard.writeText(link); setNotice('Ticket link copied.'); })}>Copy link</button>
            <a href={`https://wa.me/${whatsappNumber(booking.mobile)}?text=${encodeURIComponent(message)}`} target="_blank" rel="noreferrer">Open WhatsApp ↗</a>
            <a href={`mailto:${encodeURIComponent(booking.email)}?subject=${encodeURIComponent('Your volleyball tickets ' + booking.reference)}&body=${encodeURIComponent(message)}`}>Open email ↗</a>
          </div>
        </>}
      </div>}

      {booking.tickets.length > 0 && <div className="admin-block">
        <h3>Tickets</h3>
        {refunded && <p className="admin-error">This payment was refunded, but tickets are still valid. Block them if the customer should not enter.</p>}
        <p>Blocking stops entry at the gate. It does not refund the customer or put the place back on sale.</p>
        <ul className="admin-days">{booking.tickets.map((ticket) => {
          const number = ticketNumber(booking.reference, ticket.sequence), blocked = ticket.status === 'BLOCKED';
          return <li key={ticket.sequence}>
            <div><strong>{number}</strong>{ticket.entries.length
              ? ticket.entries.map((entry) => <span key={entry.at}>Entered {time(entry.at)} for {formatDate(entry.date)}, by {entry.staff}</span>)
              : <span>Not used yet</span>}</div>
            <div><span className={`admin-badge ${blocked ? 'is-bad' : ''}`}>{blocked ? 'Blocked' : 'Valid'}</span>
              <ReasonForm key={ticket.status} busy={busy} button={blocked ? `Unblock ${number}` : `Block ${number}`} label="Reason"
                onSubmit={(reason) => act({ action: blocked ? 'unblock' : 'block', ticket: ticket.sequence, reason }, `${number} is ${blocked ? 'valid again' : 'blocked'}.`)} /></div>
          </li>;
        })}</ul>
      </div>}

      <div className="admin-block">
        <h3>Payments</h3>
        {booking.payments.length ? <ul className="admin-days">{booking.payments.map((payment) => <li key={payment.id}>
          <div><strong>{payment.currency === 'INR' ? money.format(payment.amountPaise / 100) : `${payment.amountPaise / 100} ${payment.currency}`} · {payment.status}</strong>
            <span>{payment.id} · {payment.method ?? 'method unknown'} · {time(payment.at)}</span>
            {payment.issue && <span className={payment.resolvedAt ? '' : 'bad-text'}>{issues[payment.issue]}</span>}
            {payment.resolvedAt && <span>Settled {time(payment.resolvedAt)} by {payment.resolvedBy}: {payment.note}</span>}</div>
          {payment.issue && !payment.resolvedAt && <ReasonForm busy={busy} button="Mark as settled" label="What was done (for example, refunded in Razorpay)"
            onSubmit={(reason) => act({ action: 'settle', payment: payment.id, reason }, 'Payment problem settled.')} />}
        </li>)}</ul> : <p>No payment has been received.</p>}
        {booking.canCheck && <button type="button" disabled={busy} onClick={() => act({ action: 'check' }, 'Payment details are up to date.')}>Check with Razorpay</button>}
      </div>

      {booking.history.length > 0 && <div className="admin-block">
        <h3>Office history</h3>
        <ul className="admin-days">{booking.history.map((entry, index) => <li key={index}>
          <div><strong>{actions[entry.action] ?? entry.action}{entry.ticket ? ` ${ticketNumber(booking.reference, entry.ticket)}` : ''}</strong>
            <span>{time(entry.at)} · {entry.staff}{entry.reason ? ` · ${entry.reason}` : ''}</span></div>
        </li>)}</ul>
      </div>}
    </section>
  );
}
