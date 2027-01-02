import type { Metadata } from 'next';
import QRCode from 'qrcode';
import { notFound } from 'next/navigation';
import { razorpayReady } from '../../../src/razorpay.ts';
import { testPaymentsEnabled } from '../../../src/test-payments.ts';
import { readTickets } from '../../../src/tickets.ts';
import { readPaymentSettings } from '../../../src/payment-settings.ts';
import OrderPanel from './order-panel';
import PaymentPanel from './payment-panel';
import VenueLink from '../../venue-link';
import { passNames, passRules, ticketName } from '../../../src/pass-names.ts';
import { readBooking, type BookingStatus } from '../../../src/bookings.ts';

export const dynamic = 'force-dynamic';
// The address is the customer's private key to this booking, so keep it out of search and referrers.
export const metadata: Metadata = { title: 'Your booking | Finser App', robots: { index: false, follow: false }, referrer: 'no-referrer' };

const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const day = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const statuses: Record<BookingStatus, { title: string; text: string }> = {
  PENDING_PAYMENT: { title: 'Waiting for payment', text: 'Your tickets are reserved but not issued yet.' },
  PAID: { title: 'Booking confirmed', text: 'Your payment was received and your tickets are issued.' },
  PAYMENT_EXCEPTION: { title: 'Payment needs attention', text: 'Your ticket could not be issued. Please contact the organizer with your booking reference.' },
  EXPIRED: { title: 'Reservation expired', text: 'These tickets were released. Please make a new booking.' },
  CANCELLED: { title: 'Booking cancelled', text: 'These tickets cannot be used. Please contact the organizer with your booking reference if you have a question.' },
};

export default async function BookingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const booking = process.env.DATABASE_URL ? await readBooking(token) : null;
  if (!booking) notFound();
  const title = booking.closed ? 'This event is closed' : statuses[booking.status].title;
  const text = booking.closed ? 'This booking was made for a test event that is now disabled. Its tickets cannot be used.'
    : booking.status === 'PAYMENT_EXCEPTION' && booking.issue === 'SOLD_OUT'
    ? 'Payment received. Your ticket could not be issued because this category sold out. Please contact the organizer with your booking reference.'
    : booking.status === 'PAYMENT_EXCEPTION' && booking.issue === 'DATE_PASSED'
      ? 'Payment received. Your ticket could not be issued because a match day on this booking is no longer available. Please contact the organizer with your booking reference.'
      : booking.pass && booking.status === 'PAID' ? `Your ${passNames[booking.pass]} is ready. ${passRules[booking.pass]} Use the ${booking.category} gate.` : statuses[booking.status].text;
  const pending = booking.status === 'PENDING_PAYMENT' && !booking.closed;
  const order = booking.channel === 'WHATSAPP' && (pending || booking.status === 'EXPIRED') && !booking.closed;
  const online = booking.channel === 'ONLINE' && !booking.closed;
  const canSimulate = pending && online && testPaymentsEnabled();
  const set = booking.status === 'PAID' ? await readTickets(token) : null;
  const tickets = await Promise.all((set?.tickets ?? []).map(async (ticket) => ({
    ...ticket, image: await QRCode.toDataURL(ticket.qr, { errorCorrectionLevel: 'M', margin: 4, width: 480 }),
  })));
  const until = new Intl.DateTimeFormat('en-IN', {
    ...(order ? { day: 'numeric', month: 'short' } as const : {}), hour: 'numeric', minute: '2-digit', timeZone: booking.timeZone, timeZoneName: 'short',
  });
  return (
    <main className="page booking-page">
      <a className="wordmark" href="/" aria-label="SASC VOLLEY home">SASC VOLLEY</a>
      <h1>{title}</h1>
      <p>{text}</p>
      {!booking.closed && ['PAID', 'PENDING_PAYMENT'].includes(booking.status) && booking.notes.map(({ date, note }) => (
        <p className="day-change" key={date}><strong>{day.format(new Date(date))}:</strong> {note}</p>
      ))}
      {pending && <p>Held until <strong>{until.format(new Date(booking.expiresAt))}</strong>.</p>}
      {order && <OrderPanel booking={booking} settings={await readPaymentSettings()} />}
      {pending && online && !razorpayReady() && !canSimulate && <p>Online payment is not open yet.</p>}
      {(canSimulate || (online && razorpayReady() && (pending || (booking.status === 'EXPIRED' && booking.orderId)))) && (
        <PaymentPanel token={token} canPay={pending && razorpayReady()} canSimulate={canSimulate}
          started={razorpayReady() && Boolean(booking.orderId)} event={booking.tournament} />
      )}
      {booking.status === 'PAID' && !booking.closed && booking.ticketCount > tickets.length && (
        <p>{tickets.length ? 'Some tickets in this booking are' : 'The tickets in this booking are'} blocked and cannot be used. Please contact the organizer with your booking reference.</p>
      )}
      {tickets.length > 0 && (
        <section aria-label="Your tickets">
          {set?.test && <p className="test-ticket">Test tickets. Not valid for entry.</p>}
          <a className="checkout" href={`/api/bookings/${token}/tickets`} download>Download tickets (PDF) <span aria-hidden="true">↓</span></a>
          <p>Each person needs their own ticket. Keep these codes private.</p>
          <ul className="ticket-list">
            {tickets.map((ticket) => (
              <li key={ticket.number}>
                <img src={ticket.image} alt={`QR code for ticket ${ticket.number}`} width={200} height={200} />
                <strong>{ticket.number} · {ticket.label}</strong>
                {ticket.coupon && <span>For coupon <b>{ticket.coupon}</b></span>}
                <span>Manual code <b>{ticket.code}</b></span>
              </li>
            ))}
          </ul>
        </section>
      )}
      <dl>
        <div><dt>Booking reference</dt><dd><strong>{booking.reference}</strong></dd></div>
        <div><dt>Event</dt><dd>{booking.tournament}<br /><VenueLink venue={booking.venue} /></dd></div>
        <div><dt>Tickets</dt><dd>{booking.quantity} × {ticketName(booking)}</dd></div>
        <div><dt>{booking.dates.length > 1 ? 'Match days' : 'Match day'}</dt><dd>{booking.dates.map((date) => <span key={date}>{day.format(new Date(date))}<br /></span>)}</dd></div>
        <div><dt>Name</dt><dd>{booking.name}</dd></div>
        {booking.email && <div><dt>Email</dt><dd>{booking.email}</dd></div>}
        <div><dt>Total</dt><dd><strong>{booking.pass ? 'Complimentary' : money.format(booking.amountPaise / 100)}</strong></dd></div>
      </dl>
      <a className="nav-book" href="/#tickets">{booking.status === 'EXPIRED' ? 'Book again' : 'Back to tickets'}</a>
    </main>
  );
}
