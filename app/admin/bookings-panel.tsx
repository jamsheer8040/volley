'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { CouponAgent } from '../../src/agents.ts';
import type { BookingDetail, BookingFilter, BookingSummary } from '../../src/office.ts';
import { ticketName } from '../../src/pass-names.ts';
import type { TicketSet } from '../../src/tickets.ts';
import { whatsappLink } from '../../src/whatsapp.ts';
import AgentOptions from './agent-options';
import PaymentFields, { paymentFrom } from './payment-fields';
import { formatDate, request, type PanelProps } from './request.ts';
import TicketImages from './ticket-images';

type Found = { bookings: BookingSummary[]; more: boolean; problems: number; orders: number };
const api = '/api/admin/bookings';
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const statuses = { PAID: 'Paid', PENDING_PAYMENT: 'Waiting for payment', PAYMENT_EXCEPTION: 'No tickets issued', EXPIRED: 'Expired, not paid', CANCELLED: 'Cancelled' };
const channels = { ONLINE: 'Website, online payment', WHATSAPP: 'WhatsApp order', OFFICE: 'Issued by staff' };
const methods: Record<string, string> = { cash: 'Cash', upi: 'UPI', bank: 'Bank transfer', agent: 'Agent coupon' };
const issues: Record<string, string> = {
  AMOUNT_MISMATCH: 'The amount paid does not match the booking. No tickets were issued for it.',
  SOLD_OUT: 'Paid after the reservation ended and the category had sold out. No tickets were issued.',
  DATE_PASSED: 'Paid after a match day on the booking was no longer available. No tickets were issued.',
  EXTRA_CHARGE: 'The customer was charged again for this booking. No extra tickets were issued.',
};
const actions: Record<string, string> = {
  ticket_link_opened: 'Opened the ticket link to send', ticket_blocked: 'Blocked', ticket_unblocked: 'Unblocked',
  payment_problem_settled: 'Settled a payment problem', tickets_issued: 'Confirmed payment and issued the tickets',
  order_released: 'Released the order', sale_cancelled: 'Cancelled the booking', pass_given: 'Gave the free pass',
};
const statusText = ({ pass, status }: BookingSummary) => pass && status === 'PAID' ? 'Free pass' : statuses[status];
const isDraft = ({ channel, status }: BookingSummary) => channel === 'WHATSAPP' && status === 'PENDING_PAYMENT';
const product = (booking: BookingSummary) => `${booking.quantity} × ${ticketName(booking)}`;
const price = ({ pass, amountPaise }: BookingSummary) => pass ? 'Free' : money.format(amountPaise / 100);
const ticketNumber = (reference: string, sequence: number) => `${reference}-${String(sequence).padStart(2, '0')}`;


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

// Admins get every booking and tool. Ticket issuers get manual orders only. "initial" opens one booking straight away.
export default function BookingsPanel({ busy, run, setNotice, admin, initial }: PanelProps & { admin: boolean; initial?: string }) {
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<BookingFilter>('all');
  const [agents, setAgents] = useState<CouponAgent[]>([]);
  const [agent, setAgent] = useState(0);
  const [found, setFound] = useState<Found>();
  const [booking, setBooking] = useState<BookingDetail>();
  const [link, setLink] = useState('');
  const [preview, setPreview] = useState<TicketSet>();
  const [pdf, setPdf] = useState<File>();
  const [pdfError, setPdfError] = useState('');

  const find = async (next: BookingFilter, nextAgent = agent) => {
    setFound(await request<Found>(api, 'POST', { search, filter: next, agent: nextAgent || null }));
    setFilter(next);
    setAgent(nextAgent);
  };
  const clearLink = () => { setLink(''); setPreview(undefined); setPdf(undefined); setPdfError(''); };
  // The customer's private link, ready to send. Issuing tickets fetches it straight away.
  const getLink = async (reference: string) => {
    const result = await request<{ link: string; preview: TicketSet }>(`${api}/${reference}`, 'POST', { action: 'link' });
    setLink(result.link);
    setPreview(result.preview);
    await open(reference);
    // The page gets the PDF itself. Sharing needs the file before the tap, and browsers can refuse a separate download.
    setPdf(undefined);
    setPdfError('');
    try {
      const response = await fetch(`/api/bookings/${new URL(result.link).pathname.split('/').pop()}/tickets`);
      if (response.ok) setPdf(new File([await response.blob()], `tickets-${reference}.pdf`, { type: 'application/pdf' }));
      else setPdfError((await response.json().catch(() => null))?.error ?? 'The PDF could not be made. Try again.');
    } catch {
      setPdfError('The PDF could not be loaded. Check the connection and open the booking again.');
    }
  };
  const open = async (reference: string) => setBooking((await request<{ booking: BookingDetail }>(`${api}/${reference}`)).booking);
  // Right after sign-in the page is still busy, so wait for it before the first load.
  const started = useRef(false);
  useEffect(() => {
    if (busy || started.current) return;
    started.current = true;
    void run(async () => {
      const loadAgents = async () => setAgents((await request<{ agents: CouponAgent[] }>('/api/admin/sales?agents')).agents);
      await Promise.all([loadAgents(), initial ? getLink(initial) : find('all')]);
      if (initial) setNotice('Tickets issued. Now send them to the customer.');
    });
  }, [busy]);

  if (!booking) {
    return (
      <section className="admin-card">
        <h2>{admin ? 'Bookings' : 'Orders and issued tickets'}</h2>
        <form className="admin-search" role="search" onSubmit={(event) => { event.preventDefault(); void run(() => find(filter)); }}>
          <label>Ticket number, its last 3 digits, name, email or mobile
            <input type="search" maxLength={254} value={search} onChange={(event) => setSearch(event.target.value)} /></label>
          <button type="submit" disabled={busy}>Search</button>
        </form>
        <div className="admin-actions booking-filters">
          <label>Show<select value={filter} disabled={busy} onChange={(event) => { const next = event.target.value as BookingFilter; void run(() => find(next)); }}>
            <option value="all">{admin ? 'All bookings' : 'All orders'}</option>
            <option value="orders">WhatsApp order drafts{found ? ` (${found.orders})` : ''}</option>
            {admin && <option value="problems">Payment problems to settle{found ? ` (${found.problems})` : ''}</option>}
          </select></label>
          {agents.length > 0 && <label>Agent<select value={agent} disabled={busy} onChange={(event) => { const next = Number(event.target.value); void run(() => find(filter, next)); }}>
            <option value={0}>All agents and other bookings</option><AgentOptions agents={agents} />
          </select></label>}
          {admin && <a className="admin-link" href={api + '/export' + (agent ? '?agent=' + agent : '')} download>{agent ? 'Download this agent’s bookings (CSV)' : 'Download bookings (CSV)'}</a>}
        </div>
        {found && agent > 0 && found.bookings.length > 0 && <p role="status"><strong>{agents.find(({ id }) => id === agent)?.name}</strong>: {found.bookings.length} {found.bookings.length === 1 ? 'booking' : 'bookings'} · tickets in them: {found.bookings.reduce((sum, row) => sum + row.quantity, 0)}</p>}
        {found && (found.bookings.length ? <ul className="booking-list">
          {found.bookings.map((row) => <li key={row.reference}>
            <button type="button" disabled={busy} onClick={() => void run(async () => { clearLink(); await open(row.reference); })}>
              <span><strong>{row.name}</strong><small>{row.reference} · {row.mobile}{{ ONLINE: '', WHATSAPP: ' · WhatsApp', OFFICE: row.agent ? '' : ' · Staff' }[row.channel]}{row.agent && <><br />Agent {row.agent}</>}</small></span>
              <span>{product(row)}<small>{price(row)}{row.test ? ' · test' : ''}</small></span>
              <span className={`admin-badge ${row.problems ? 'is-bad' : ''}`}>{row.problems ? 'Payment problem' : isDraft(row) ? 'Draft, confirm payment' : statusText(row)}</span>
            </button>
          </li>)}
        </ul> : <p>{agent && !search ? 'No QR tickets given for this agent yet.' : 'No bookings found.'}</p>)}
        {found?.more && <p>Showing the latest {found.bookings.length}. Search for a name or mobile number to narrow the list.</p>}
      </section>
    );
  }

  const time = (value: string) => new Date(value).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: booking.timeZone });
  const act = (body: object, message: string) => void run(async () => {
    await request(`${api}/${booking.reference}`, 'POST', body);
    setNotice(message);
    // Blocking or cancelling changes which tickets may be sent.
    clearLink();
    await open(booking.reference);
  });
  const waiting = booking.channel === 'WHATSAPP' && (booking.status === 'PENDING_PAYMENT' || booking.status === 'EXPIRED');
  const valid = booking.tickets.filter(({ status }) => status === 'VALID').length;
  const refunded = valid > 0 && booking.payments.some(({ status, issue }) => status === 'refunded' && !issue);
  const message = `Hello ${booking.name}, here are your volleyball tickets for booking ${booking.reference}. Keep this link private: ${link}`;
  return (
    <section className="admin-card booking-detail">
      <button type="button" className="plain" disabled={busy} onClick={() => { setBooking(undefined); clearLink(); void run(() => find(filter)); }}>← Back to bookings</button>
      <h2>{booking.reference}</h2>
      <p><span className={`admin-badge ${booking.status === 'PAYMENT_EXCEPTION' ? 'is-bad' : ''}`}>{isDraft(booking) ? 'WhatsApp order draft, not paid yet' : statusText(booking)}</span>{booking.test && ' Test booking, not valid for entry'}</p>
      <dl>
        <div><dt>Name</dt><dd>{booking.name}</dd></div>
        <div><dt>Mobile</dt><dd>{booking.mobile}</dd></div>
        {booking.email && <div><dt>Email</dt><dd>{booking.email}</dd></div>}
        <div><dt>Tickets</dt><dd>{product(booking)}</dd></div>
        <div><dt>Match days</dt><dd>{booking.dates.map(formatDate).join(', ')}</dd></div>
        <div><dt>Total</dt><dd>{price(booking)}</dd></div>
        <div><dt>Booked</dt><dd>{time(booking.createdAt)}</dd></div>
        <div><dt>Came through</dt><dd>{channels[booking.channel]}</dd></div>
        {booking.agent && <div><dt>Agent and coupons</dt><dd>{booking.agent}</dd></div>}
      </dl>

      {waiting && <div className="admin-block">
        <h3>Confirm payment and issue the tickets</h3>
        <p>{booking.status === 'EXPIRED' ? 'This order expired, so its places went back on sale. You can still issue it if enough places are left.' : `The places are held until ${time(booking.expiresAt)}.`}</p>
        <p>Check that the money arrived in your own bank or UPI app. Do not rely on a screenshot from the customer.</p>
        <form className="admin-form" onSubmit={(event) => {
          event.preventDefault();
          const payment = paymentFrom(new FormData(event.currentTarget));
          void run(async () => {
            await request(`${api}/${booking.reference}`, 'POST', { action: 'issue', ...payment });
            await getLink(booking.reference);
            setNotice('Tickets issued. Now send them to the customer.');
          });
        }}><fieldset disabled={busy}>
          <PaymentFields totalPaise={booking.amountPaise} first="upi" />
          <button type="submit">Payment received, issue {booking.quantity} {booking.quantity === 1 ? 'ticket' : 'tickets'}</button>
        </fieldset></form>
        <div className="admin-links">
          <a href={whatsappLink(booking.mobile, `Hello ${booking.name}, about your volleyball ticket order ${booking.reference} for ${money.format(booking.amountPaise / 100)}: `)} target="_blank" rel="noreferrer">Message the customer ↗</a>
        </div>
        {booking.status === 'PENDING_PAYMENT' && <ReasonForm busy={busy} button="Release this order" label="Reason (for example, customer changed their mind)"
          onSubmit={(reason) => act({ action: 'release', reason }, 'Order released. Its places are back on sale.')} />}
      </div>}

      {booking.status === 'PAID' && valid > 0 && <div className="admin-block">
        <h3>Send the tickets</h3>
        {!link ? <>
          <p>Check that you are speaking to the customer first. Anyone with the link can use the tickets.</p>
          <button type="button" disabled={busy} onClick={() => void run(() => getLink(booking.reference))}>Get the ticket link</button>
        </> : <>
          <p><a className="send-whatsapp" href={whatsappLink(booking.mobile, message)} target="_blank" rel="noreferrer">Send tickets on WhatsApp ↗</a></p>
          <p>WhatsApp opens a chat with {booking.mobile}. The message and the link to the QR tickets are ready, so you only press send.</p>
          <input readOnly aria-label="Ticket link" value={link} onFocus={(event) => event.target.select()} />
          <div className="admin-links">
            <button type="button" onClick={() => void run(async () => { await navigator.clipboard.writeText(link); setNotice('Ticket link copied.'); })}>Copy link</button>
            {pdf && navigator.canShare?.({ files: [pdf] }) && <button type="button" onClick={() => { navigator.share({ files: [pdf] }).catch(() => {}); }}>Share ticket PDF</button>}
            {booking.email && <a href={`mailto:${encodeURIComponent(booking.email)}?subject=${encodeURIComponent('Your volleyball tickets ' + booking.reference)}&body=${encodeURIComponent(message)}`}>Open email ↗</a>}
          </div>
          {preview && <TicketImages preview={preview} pdf={pdf} pdfError={pdfError} />}
        </>}
      </div>}

      {booking.tickets.length > 0 && <div className="admin-block">
        <h3>Tickets</h3>
        {refunded && <p className="admin-error">This payment was refunded, but tickets are still valid. Block them if the customer should not enter.</p>}
        {admin && booking.status === 'PAID' && <p>Blocking stops entry at the gate. It does not refund the customer or put the place back on sale.</p>}
        <ul className="admin-days">{booking.tickets.map((ticket) => {
          const number = ticketNumber(booking.reference, ticket.sequence), blocked = ticket.status === 'BLOCKED';
          return <li key={ticket.sequence}>
            <div><strong>{number} · {ticket.label}</strong>{ticket.coupon && <span>Coupon <b>{ticket.coupon}</b></span>}{ticket.entries.length
              ? ticket.entries.map((entry) => <span key={entry.at}>Entered {time(entry.at)}{entry.counts ? ` for ${formatDate(entry.date)}` : ''}, by {entry.staff}{!entry.counts && '. The match day changed, so this ticket can enter again.'}</span>)
              : <span>Not used yet</span>}</div>
            <div><span className={`admin-badge ${blocked ? 'is-bad' : ''}`}>{blocked ? 'Blocked' : 'Valid'}</span>
              {admin && booking.status === 'PAID' && <ReasonForm key={ticket.status} busy={busy} button={blocked ? `Unblock ${number}` : `Block ${number}`} label="Reason"
                onSubmit={(reason) => act({ action: blocked ? 'unblock' : 'block', ticket: ticket.sequence, reason }, `${number} is ${blocked ? 'valid again' : 'blocked'}.`)} />}</div>
          </li>;
        })}</ul>
        {admin && booking.status === 'PAID' && booking.channel !== 'ONLINE' && <>
          <p>Cancel the booking if it was issued by mistake. All its tickets stop working and the places go back on sale. Return any money yourself. An agent's coupons become unsold again.</p>
          <ReasonForm busy={busy} button="Cancel this booking" label="Reason, and whether the money was returned"
            onSubmit={(reason) => act({ action: 'cancel', reason }, 'Booking cancelled. Its places are back on sale.')} />
        </>}
      </div>}

      <div className="admin-block">
        <h3>Payments</h3>
        {booking.payments.length ? <ul className="admin-days">{booking.payments.map((payment) => <li key={payment.id}>
          <div><strong>{payment.currency === 'INR' ? money.format(payment.amountPaise / 100) : `${payment.amountPaise / 100} ${payment.currency}`} · {payment.method === 'agent' ? 'to collect from the agent' : payment.recordedBy ? 'received' : payment.status}</strong>
            {payment.recordedBy ? <span>{methods[payment.method ?? '']}{payment.bankReference ? ` · ${payment.bankReference}` : ''} · {time(payment.at)} · {payment.method === 'agent' ? 'issued' : 'confirmed'} by {payment.recordedBy}</span>
              : <span>{payment.id} · {payment.method ?? 'method unknown'} · {time(payment.at)}</span>}
            {payment.issue && <span className={payment.resolvedAt ? '' : 'bad-text'}>{issues[payment.issue]}</span>}
            {payment.resolvedAt && <span>Settled {time(payment.resolvedAt)} by {payment.resolvedBy}: {payment.note}</span>}</div>
          {payment.issue && !payment.resolvedAt && <ReasonForm busy={busy} button="Mark as settled" label="What was done (for example, refunded in Razorpay)"
            onSubmit={(reason) => act({ action: 'settle', payment: payment.id, reason }, 'Payment problem settled.')} />}
        </li>)}</ul> : <p>{booking.pass ? 'This is a free pass from the committee, so there is nothing to pay.' : 'No payment has been received.'}</p>}
        {booking.canCheck && <button type="button" disabled={busy} onClick={() => act({ action: 'check' }, 'Payment details are up to date.')}>Check with Razorpay</button>}
      </div>

      {booking.history.length > 0 && <div className="admin-block">
        <h3>Office history</h3>
        <ul className="admin-days">{booking.history.map((entry, index) => <li key={index}>
          <div><strong>{entry.action === 'tickets_issued' && entry.reason ? 'Issued tickets for an agent' : actions[entry.action] ?? entry.action}{entry.ticket ? ` ${ticketNumber(booking.reference, entry.ticket)}` : ''}</strong>
            <span>{time(entry.at)} · {entry.staff}{entry.reason ? ` · ${entry.reason}` : ''}</span></div>
        </li>)}</ul>
      </div>}
    </section>
  );
}
