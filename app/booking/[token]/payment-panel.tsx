'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';

type Order = { key: string; orderId: string; amount: number; currency: string; reference: string; timeout: number; name: string; email: string; mobile: string };
type Checkout = { open: () => void };
declare global { interface Window { Razorpay?: new (options: object) => Checkout } }

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function loadCheckout() {
  if (window.Razorpay) return;
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = 'https://checkout.razorpay.com/v1/checkout.js';
    script.onload = () => resolve();
    script.onerror = () => { script.remove(); reject(new Error('The payment window could not load. Check your connection and try again.')); };
    document.head.append(script);
  });
}

export default function PaymentPanel({ token, canPay, canSimulate, started, event }: { token: string; canPay: boolean; canSimulate: boolean; started: boolean; event: string }) {
  const router = useRouter();
  const checkedOnce = useRef(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');

  const post = useCallback(async (action: 'pay' | 'status' | 'test-payment') => {
    const response = await fetch(`/api/bookings/${token}/${action}`, { method: 'POST' });
    const body = await response.json().catch(() => null);
    if (!response.ok) throw new Error(body?.error ?? 'Something went wrong. Please try again.');
    return body;
  }, [token]);

  // Returns true once the booking is settled either way.
  const check = useCallback(async () => {
    const { status } = await post('status');
    if (status !== 'PAID' && status !== 'PAYMENT_EXCEPTION') return false;
    router.refresh();
    return true;
  }, [post, router]);

  useEffect(() => {
    if (!started || checkedOnce.current) return;
    checkedOnce.current = true;
    check().catch(() => {});
  }, [started, check]);

  async function confirm() {
    setBusy(true);
    setMessage('Confirming your payment…');
    for (let attempt = 0; attempt < 10; attempt++) {
      if (await check().catch(() => false)) return;
      await pause(3000);
    }
    setBusy(false);
    setMessage('Your payment is not confirmed yet. Do not pay again if money left your account. Check again in a few minutes.');
  }

  async function pay() {
    setBusy(true);
    setMessage('');
    try {
      await loadCheckout();
      const { order } = await post('pay') as { order: Order };
      new window.Razorpay!({
        key: order.key, order_id: order.orderId, amount: order.amount, currency: order.currency,
        name: event, description: `Booking ${order.reference}`, timeout: order.timeout,
        prefill: { name: order.name, email: order.email, contact: order.mobile },
        handler: () => { void confirm(); },
        modal: { ondismiss: () => { setBusy(false); check().catch(() => {}); } },
      }).open();
    } catch (failure) {
      setBusy(false);
      setMessage((failure as Error).message);
    }
  }

  async function simulate() {
    setBusy(true);
    setMessage('');
    try {
      await post('test-payment');
      router.refresh();
    } catch (failure) {
      setBusy(false);
      setMessage((failure as Error).message);
    }
  }

  async function checkNow() {
    setBusy(true);
    setMessage('');
    try {
      if (!await check()) setMessage('No completed payment was found yet.');
    } catch (failure) { setMessage((failure as Error).message); }
    setBusy(false);
  }

  return (
    <div className="payment-panel">
      {canPay && <button type="button" className="checkout" disabled={busy} onClick={pay}>Pay now <span aria-hidden="true">↗</span></button>}
      {canSimulate && <button type="button" className="nav-book" disabled={busy} onClick={simulate}>Simulate payment (test only)</button>}
      {started && <button type="button" className="nav-book" disabled={busy} onClick={checkNow}>Already paid? Check again</button>}
      <p role="status">{message}</p>
    </div>
  );
}
