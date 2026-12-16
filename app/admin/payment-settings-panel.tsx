'use client';

import { useEffect, useRef, useState } from 'react';
import type { OrderMode, PaymentSettings } from '../../src/payment-settings.ts';
import { request, type PanelProps } from './request.ts';

type Loaded = { settings: PaymentSettings; onlineReady: boolean };

export default function PaymentSettingsPanel({ event, live, busy, run, setNotice }: PanelProps & { event: number; live: boolean }) {
  const api = '/api/admin/payment-settings?event=' + event;
  const [loaded, setLoaded] = useState<Loaded>();
  const [mode, setMode] = useState<OrderMode>('ONLINE');
  const load = async () => {
    const result = await request<Loaded>(api);
    setLoaded(result);
    setMode(result.settings.mode);
  };
  const started = useRef(false);
  useEffect(() => {
    if (busy || started.current) return;
    started.current = true;
    void run(load);
  }, [busy]);

  if (!loaded) return <section className="admin-card"><h2>Payment settings</h2></section>;
  const { settings } = loaded;
  return (
    <section className="admin-card">
      <h2>Payment settings</h2>
      <p>{live ? 'Now in use' : 'Ready for this event'}: <strong>{settings.mode === 'ONLINE' ? 'online payment' : 'WhatsApp orders'}</strong>. A change applies to new bookings only. Staff can issue tickets in both modes.</p>
      <form className="admin-form" onSubmit={(submitted) => {
        submitted.preventDefault();
        const form = new FormData(submitted.currentTarget);
        void run(async () => {
          await request(api, 'PUT', { mode, whatsapp: form.get('whatsapp'), upiId: form.get('upiId'), upiName: form.get('upiName') });
          await load();
          setNotice(mode === 'ONLINE' ? 'Saved. New customers pay online.' : 'Saved. New customers order on WhatsApp.');
        });
      }}><fieldset disabled={busy}>
        <label className="admin-check"><input type="radio" name="mode" checked={mode === 'ONLINE'} onChange={() => setMode('ONLINE')} /> Online payment: customers pay through Razorpay and get tickets automatically</label>
        {mode === 'ONLINE' && !loaded.onlineReady && <p className="admin-error">Razorpay is not connected yet, so customers cannot pay online.</p>}
        <label className="admin-check"><input type="radio" name="mode" checked={mode === 'WHATSAPP'} onChange={() => setMode('WHATSAPP')} /> WhatsApp orders: customers send the order on WhatsApp and staff issue the tickets</label>
        <div className="admin-cols">
          <label>WhatsApp number for orders<input name="whatsapp" type="tel" maxLength={30} required={mode === 'WHATSAPP'} defaultValue={settings.whatsapp ? '+' + settings.whatsapp : ''} /></label>
          <label>UPI ID (optional)<input name="upiId" maxLength={100} placeholder="name@bank" autoComplete="off" defaultValue={settings.upiId ?? ''} /></label>
          <label>Name on the UPI account (optional)<input name="upiName" maxLength={100} autoComplete="off" defaultValue={settings.upiName ?? ''} /></label>
        </div>
        <p>Customers see the UPI ID and a payment QR code after ordering. Check it carefully, because their money goes there.</p>
        <button type="submit">Save payment settings</button>
      </fieldset></form>
    </section>
  );
}
