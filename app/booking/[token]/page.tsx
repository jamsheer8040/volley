import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { readBooking, type BookingStatus } from '../../../src/bookings.ts';

export const dynamic = 'force-dynamic';
// The address is the customer's private key to this booking, so keep it out of search and referrers.
export const metadata: Metadata = { title: 'Your booking | VOLLEY.', robots: { index: false, follow: false }, referrer: 'no-referrer' };

const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const day = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const statuses: Record<BookingStatus, { title: string; text: string }> = {
  PENDING_PAYMENT: { title: 'Waiting for payment', text: 'Your tickets are reserved but not issued yet.' },
  PAID: { title: 'Booking confirmed', text: 'Your payment was received.' },
  PAYMENT_EXCEPTION: { title: 'Payment needs attention', text: 'Your ticket could not be issued. Please contact the organizer with your booking reference.' },
  EXPIRED: { title: 'Reservation expired', text: 'These tickets were released. Please make a new booking.' },
};

export default async function BookingPage({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  const booking = process.env.DATABASE_URL ? await readBooking(token) : null;
  if (!booking) notFound();
  const { title, text } = statuses[booking.status];
  const until = new Intl.DateTimeFormat('en-IN', { hour: 'numeric', minute: '2-digit', timeZone: booking.timeZone, timeZoneName: 'short' });
  return (
    <main className="page booking-page">
      <a className="wordmark" href="/" aria-label="Volley home">VOLLEY<span>.</span></a>
      <h1>{title}</h1>
      <p>{text}</p>
      {booking.status === 'PENDING_PAYMENT' && <p>Held until <strong>{until.format(new Date(booking.expiresAt))}</strong>.</p>}
      <dl>
        <div><dt>Booking reference</dt><dd><strong>{booking.reference}</strong></dd></div>
        <div><dt>Event</dt><dd>{booking.tournament}<br />{booking.venue}</dd></div>
        <div><dt>Tickets</dt><dd>{booking.quantity} × {booking.category} {booking.type === 'daily' ? 'daily ticket' : 'season pass'}</dd></div>
        <div><dt>{booking.dates.length > 1 ? 'Match days' : 'Match day'}</dt><dd>{booking.dates.map((date) => <span key={date}>{day.format(new Date(date))}<br /></span>)}</dd></div>
        <div><dt>Name</dt><dd>{booking.name}</dd></div>
        <div><dt>Email</dt><dd>{booking.email}</dd></div>
        <div><dt>Total</dt><dd><strong>{money.format(booking.amountPaise / 100)}</strong></dd></div>
      </dl>
      <a className="nav-book" href="/#tickets">{booking.status === 'EXPIRED' ? 'Book again' : 'Back to tickets'}</a>
    </main>
  );
}
