'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { checkoutPolicy } from '../src/guest-checkout.ts';
import type { Category } from '../src/inventory.ts';

type Hold = { channel: string; reference: string; token: string; expiresAt: string; totalPaise: number };
type Props = {
  enabled: boolean;
  byWhatsapp: boolean;
  testMode: boolean;
  type: 'daily' | 'season';
  category?: Category;
  quantity: number;
  unitPricePaise: number;
  coveredDates: string[];
  displayDates: string;
  onHoldChange: (active: boolean) => void;
};

const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });
const expiryTime = new Intl.DateTimeFormat('en-IN', {
  hour: 'numeric', minute: '2-digit', second: '2-digit', timeZoneName: 'short',
});

export default function CheckoutReview({
  enabled, byWhatsapp, testMode, type, category, quantity, unitPricePaise, coveredDates, displayDates, onHoldChange,
}: Props) {
  const attempt = useRef<{ id: string; request: string } | null>(null);
  const submitting = useRef(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [hold, setHold] = useState<Hold>();
  const [expired, setExpired] = useState(false);

  useEffect(() => {
    if (!hold) return;
    const timer = window.setTimeout(() => {
      setExpired(true);
      onHoldChange(false);
    }, Math.max(0, new Date(hold.expiresAt).getTime() - Date.now()));
    return () => window.clearTimeout(timer);
  }, [hold, onHoldChange]);

  async function reserve(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitting.current || hold || !category) return;
    setError('');
    const values = new FormData(event.currentTarget);
    const form = {
      name: values.get('name'), mobile: values.get('mobile'), email: values.get('email'),
      confirmEmail: values.get('confirmEmail'), acceptPolicy: values.has('acceptPolicy'),
      policyVersion: checkoutPolicy.version, expectedPricePaise: unitPricePaise, expectedDates: coveredDates,
    };
    if (String(form.email).trim().toLowerCase() !== String(form.confirmEmail).trim().toLowerCase()) {
      setError('The email addresses must match.');
      return;
    }
    const request = { type, category, quantity, date: type === 'daily' ? coveredDates[0] : null, guest: form };
    const requestKey = JSON.stringify(request);
    if (attempt.current?.request !== requestKey) attempt.current = { id: crypto.randomUUID(), request: requestKey };

    submitting.current = true;
    setBusy(true);
    try {
      const result = await fetch('/api/checkout/holds', {
        method: 'POST', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...request, id: attempt.current.id }),
      });
      const response = await result.json().catch(() => null);
      if (!result.ok || !response?.hold) {
        throw new Error(response?.error ?? 'Unable to reserve these tickets. Please try again.');
      }
      setHold(response.hold);
      onHoldChange(true);
      // The order still has to be sent, so take the customer straight to that step.
      if (response.hold.channel === 'WHATSAPP') window.location.assign('/booking/' + response.hold.token);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Unable to reserve these tickets. Please try again.');
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  return (
    <div className="checkout-review" onKeyDown={(event) => {
      if (event.key === 'Escape' && submitting.current) event.preventDefault();
    }}>
      <h2 id="review-title">Review your booking</h2>
      <p>{quantity} × {category} {type === 'daily' ? 'daily ticket' : 'season pass'} · <strong>{money.format((hold?.totalPaise ?? unitPricePaise * quantity) / 100)}</strong></p>
      <p>{displayDates}</p>
      {!enabled ? <p>This is a booking preview. No payment will be taken and no ticket will be issued.</p> :
        hold ? (
          <div className="checkout-result" role="status">
            {expired ? <><strong>Reservation expired</strong><p>Refresh availability to make a new selection.</p><a className="nav-book" href="/">Refresh availability</a></>
              : <><strong>Tickets held until {expiryTime.format(new Date(hold.expiresAt))}</strong>
                <p className="checkout-reference">Booking reference <strong>{hold.reference}</strong></p><p>No payment has been taken yet. {hold.channel === 'WHATSAPP' ? 'Continue to send your order and pay.' : 'Continue to your booking page to pay.'}</p>
                <a className="nav-book" href={`/booking/${hold.token}`}>Continue</a></>}
          </div>
        ) : (
          <form className="checkout-fields" onSubmit={reserve}>
            {testMode && <p>Test checkout. Use sample contact details.</p>}
            {byWhatsapp && <p>You send the order to the organizer on WhatsApp and pay them directly.</p>}
            <fieldset disabled={busy}>
              <label>Full name<input name="name" autoComplete="name" maxLength={120} required /></label>
              <label>Mobile number<input name="mobile" type="tel" autoComplete="tel" maxLength={30} required /></label>
              <label>Email address<input name="email" type="email" autoComplete="email" maxLength={254} required /></label>
              <label>Confirm email address<input name="confirmEmail" type="email" maxLength={254} required /></label>
              <details><summary>Ticket terms and no-refund policy</summary><p>{checkoutPolicy.text}</p></details>
              <label className="checkout-consent"><input name="acceptPolicy" type="checkbox" required /> I accept the ticket terms and no-refund policy.</label>
              {error && <p className="checkout-error" role="alert">{error}</p>}
              <button className="checkout" type="submit">{busy ? 'Reserving…' : byWhatsapp ? 'Place order' : 'Reserve tickets'}</button>
            </fieldset>
          </form>
        )}
      <form method="dialog"><button className="nav-book" disabled={busy}>Back to tickets</button></form>
    </div>
  );
}
