import QRCode from 'qrcode';
import type { Booking } from '../../../src/bookings.ts';
import type { PaymentSettings } from '../../../src/payment-settings.ts';
import { whatsappLink } from '../../../src/whatsapp.ts';

const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const day = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

// The private booking link is left out, because it will open the tickets once they are issued.
function orderMessage(booking: Booking) {
  return [
    `Ticket order ${booking.reference}`,
    `Name: ${booking.name}`, `Mobile: ${booking.mobile}`, ...(booking.email ? [`Email: ${booking.email}`] : []),
    `Tickets: ${booking.quantity} × ${booking.category} ${booking.type === 'daily' ? 'daily ticket' : 'season pass'}`,
    `Match ${booking.dates.length > 1 ? 'days' : 'day'}: ${booking.dates.map((date) => day.format(new Date(date))).join(', ')}`,
    `Total: ${money.format(booking.amountPaise / 100)}`,
  ].join('\n');
}

export default async function OrderPanel({ booking, settings }: { booking: Booking; settings: PaymentSettings | null }) {
  const pending = booking.status === 'PENDING_PAYMENT';
  const chat = settings?.whatsapp && whatsappLink('+' + settings.whatsapp, orderMessage(booking));
  if (!pending) return chat ? <p>Already paid? Do not pay again. <a href={chat} target="_blank" rel="noreferrer">Message the organizer on WhatsApp ↗</a></p> : null;
  const upi = settings?.upiId && 'upi://pay?' + Object.entries({
    pa: settings.upiId, pn: settings.upiName ?? booking.tournament, am: (booking.amountPaise / 100).toFixed(2), cu: 'INR', tn: booking.reference,
  }).map(([key, value]) => `${key}=${encodeURIComponent(value)}`).join('&');
  return (
    <section className="order-steps" aria-label="Complete your order">
      <ol>
        <li>
          <h2>Send your order</h2>
          <p>WhatsApp opens with your order details. Press send in WhatsApp so the organizer receives them.</p>
          {chat ? <a className="checkout" href={chat} target="_blank" rel="noreferrer">Send order on WhatsApp <span aria-hidden="true">↗</span></a>
            : <p>Contact the organizer with your booking reference.</p>}
        </li>
        <li>
          <h2>Pay {money.format(booking.amountPaise / 100)}</h2>
          {upi ? <>
            <p>Pay the exact amount to this UPI ID and add <strong>{booking.reference}</strong> as the note.</p>
            <p className="upi-id"><strong>{settings.upiId}</strong>{settings.upiName && <span>{settings.upiName}</span>}</p>
            <img src={await QRCode.toDataURL(upi, { errorCorrectionLevel: 'M', margin: 4, width: 480 })} alt={`UPI payment code for ${settings.upiId}`} width={200} height={200} />
            <a className="nav-book" href={upi}>Open a UPI app on this phone</a>
          </> : <p>The organizer will reply on WhatsApp with how to pay.</p>}
        </li>
        <li>
          <h2>Get your tickets</h2>
          <p>The organizer checks the payment and sends your tickets on WhatsApp. They also appear on this page, so save its address.</p>
        </li>
      </ol>
    </section>
  );
}
