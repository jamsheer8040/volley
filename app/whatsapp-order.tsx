'use client';

import { useState, type FormEvent } from 'react';
import { checkoutPolicy } from '../src/guest-checkout.ts';
import type { Category } from '../src/inventory.ts';
import { newReference } from '../src/reference.ts';
import { whatsappLink } from '../src/whatsapp.ts';

export type WhatsappSettings = { whatsapp: string; upiId: string | null; upiName: string | null };
type Props = {
  settings: WhatsappSettings; event: string; type: 'daily' | 'season'; category?: Category;
  quantity: number; unitPricePaise: number; displayDates: string; testMode: boolean;
};
const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

// Nothing is saved on the server. The order exists only in the WhatsApp chat until staff issue the tickets.
export default function WhatsappOrder({ settings, event, type, category, quantity, unitPricePaise, displayDates, testMode }: Props) {
  const [order, setOrder] = useState<{ reference: string; chat: string; upi?: string; qr?: string }>();
  const total = unitPricePaise * quantity;
  const product = `${quantity} × ${category} ${type === 'daily' ? 'daily ticket' : 'season pass'}`;

  async function send(submitted: FormEvent<HTMLFormElement>) {
    submitted.preventDefault();
    const form = new FormData(submitted.currentTarget);
    const value = (name: string) => String(form.get(name)).trim();
    const reference = newReference();
    const chat = whatsappLink('+' + settings.whatsapp, [
      `Ticket order ${reference}`, `Name: ${value('name')}`, `WhatsApp: ${value('mobile')}`,
      ...(value('email') ? [`Email: ${value('email')}`] : []),
      `Tickets: ${product}`, `Match ${type === 'daily' ? 'day' : 'days'}: ${displayDates}`, `Total: ${money.format(total / 100)}`,
    ].join('\n'));
    // Open it straight from the tap, because browsers block windows that open later.
    window.open(chat, '_blank', 'noopener');
    const upi = settings.upiId ? 'upi://pay?' + Object.entries({
      pa: settings.upiId, pn: settings.upiName ?? event, am: (total / 100).toFixed(2), cu: 'INR', tn: reference,
    }).map(([key, text]) => `${key}=${encodeURIComponent(text)}`).join('&') : undefined;
    setOrder({ reference, chat, upi });
    if (!upi) return;
    const { toDataURL } = await import('qrcode');
    const qr = await toDataURL(upi, { errorCorrectionLevel: 'M', margin: 4, width: 480 });
    setOrder({ reference, chat, upi, qr });
  }

  return (
    <div className="checkout-review">
      <h2 id="review-title">{order ? 'Finish on WhatsApp' : 'Review your order'}</h2>
      <p>{product} · <strong>{money.format(total / 100)}</strong></p>
      <p>{displayDates}</p>
      {order ? (
        <div className="checkout-result" role="status">
          <p>Order reference <strong>{order.reference}</strong></p>
          <p>Press send in WhatsApp so the organizer receives your order.</p>
          <a className="nav-book" href={order.chat} target="_blank" rel="noreferrer">Open WhatsApp again</a>
          {order.upi ? <>
            <p>Pay exactly <strong>{money.format(total / 100)}</strong> to this UPI ID, with <strong>{order.reference}</strong> as the note.</p>
            <p className="upi-id"><strong>{settings.upiId}</strong>{settings.upiName && <span>{settings.upiName}</span>}</p>
            {order.qr && <img src={order.qr} alt={`UPI payment code for ${settings.upiId}`} width={180} height={180} />}
            <p><a href={order.upi}>Open a UPI app on this phone</a></p>
          </> : <p>The organizer will reply with how to pay.</p>}
          <p>Your seats are confirmed only when the organizer sends your tickets on WhatsApp.</p>
        </div>
      ) : (
        <form className="checkout-fields" onSubmit={send}>
          {testMode && <p>Test checkout. Use sample contact details.</p>}
          <p>You send this order to the organizer on WhatsApp and pay them directly. They reply with your tickets.</p>
          <fieldset>
            <label>Full name<input name="name" autoComplete="name" maxLength={120} required /></label>
            <label>WhatsApp number<input name="mobile" type="tel" autoComplete="tel" maxLength={30} required
              pattern="\+?[0-9 \(\)\-]{8,20}" title="Enter a valid mobile number" /></label>
            <label>Email address (optional)<input name="email" type="email" autoComplete="email" maxLength={254} /></label>
            <details><summary>Ticket terms and no-refund policy</summary><p>{checkoutPolicy.text}</p></details>
            <label className="checkout-consent"><input name="acceptPolicy" type="checkbox" required /> I accept the ticket terms and no-refund policy.</label>
            <button className="checkout" type="submit">Order on WhatsApp <span aria-hidden="true">↗</span></button>
          </fieldset>
        </form>
      )}
      <form method="dialog"><button className="nav-book">Back to tickets</button></form>
    </div>
  );
}
