'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Catalog } from '../../src/catalog.ts';
import { ticketCategories, type Category } from '../../src/inventory.ts';
import PaymentFields, { paymentFrom } from './payment-fields';
import { formatDate, request, type PanelProps } from './request.ts';

const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

export default function IssuePanel({ busy, run, onIssued }: Omit<PanelProps, 'setNotice'> & { onIssued: (reference: string) => void }) {
  const [catalog, setCatalog] = useState<Catalog | null>();
  const [type, setType] = useState<'daily' | 'season'>('daily');
  const [date, setDate] = useState('');
  const [category, setCategory] = useState<Category>('Gallery');
  const [quantity, setQuantity] = useState(1);
  const attempt = useRef<{ id: string; sale: string } | null>(null);

  const load = async () => setCatalog((await request<{ catalog: Catalog | null }>('/api/catalog')).catalog);
  const started = useRef(false);
  useEffect(() => {
    if (busy || started.current) return;
    started.current = true;
    void run(load);
  }, [busy]);

  const days = catalog?.days ?? [];
  const day = days.find((item) => item.date === date) ?? days[0];
  const offer = (type === 'daily' ? day?.availability : catalog?.season)?.[category];
  const open = offer?.status === 'Available' && offer.pricePaise !== null;
  const total = open ? offer.pricePaise! * quantity : 0;

  function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!open) return;
    const form = new FormData(event.currentTarget);
    const sale = {
      type, category, quantity, date: type === 'daily' ? day.date : null, payment: paymentFrom(form), order: form.get('order'),
      guest: {
        name: form.get('name'), mobile: form.get('mobile'), email: form.get('email'), expectedPricePaise: offer.pricePaise,
        expectedDates: type === 'daily' ? [day.date] : days.map((item) => item.date),
      },
    };
    // Sending the same details again after a lost reply returns the first sale instead of making another.
    const key = JSON.stringify(sale);
    if (attempt.current?.sale !== key) attempt.current = { id: crypto.randomUUID(), sale: key };
    const { id } = attempt.current;
    void run(async () => {
      try {
        onIssued((await request<{ reference: string }>('/api/admin/sales', 'POST', { ...sale, id })).reference);
      } catch (failure) {
        await load().catch(() => {});
        throw failure;
      }
    });
  }

  return (
    <section className="admin-card">
      <h2>Issue tickets</h2>
      <p>Use this for WhatsApp orders and for anyone who paid the organizer directly. Your account is saved with every ticket you issue.</p>
      {catalog && !days.length && <p>No match days are on sale.</p>}
      {days.length > 0 && <form className="admin-form" onSubmit={issue}><fieldset disabled={busy}>
        <div className="admin-cols">
          <label>Customer name<input name="name" maxLength={120} required autoComplete="off" /></label>
          <label>WhatsApp number<input name="mobile" type="tel" maxLength={30} required autoComplete="off" /></label>
          <label>Email (optional)<input name="email" type="email" maxLength={254} autoComplete="off" /></label>
          <label>Order reference from WhatsApp (optional)<input name="order" maxLength={12} placeholder="SV…" autoComplete="off" /></label>
        </div>
        <div className="admin-cols">
          <label>Ticket type<select value={type} onChange={(event) => setType(event.target.value as typeof type)}>
            <option value="daily">Daily ticket</option><option value="season">Season pass</option></select></label>
          {type === 'daily' && <label>Match day<select value={day.date} onChange={(event) => setDate(event.target.value)}>
            {days.map((item) => <option key={item.date} value={item.date}>{formatDate(item.date)}</option>)}</select></label>}
          <label>Category<select value={category} onChange={(event) => setCategory(event.target.value as Category)}>
            {ticketCategories.map((name) => <option key={name}>{name}</option>)}</select></label>
          <label>Tickets<input type="number" min={1} max={Math.min(99, offer?.remaining || 1)} required value={quantity || ''}
            onChange={(event) => setQuantity(Math.trunc(Number(event.target.value)))} /></label>
        </div>
        <p role="status">{open ? <>{offer.remaining} left · Total to receive <strong>{money.format(total / 100)}</strong></> : offer?.status ?? 'Sales Closed'}</p>
        <PaymentFields totalPaise={total} />
        <p>Check that the money arrived in your own bank or UPI app before you issue tickets.</p>
        <button type="submit" disabled={!open}>{busy ? 'Issuing…' : 'Issue tickets'}</button>
      </fieldset></form>}
    </section>
  );
}
