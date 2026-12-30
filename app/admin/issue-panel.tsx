'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { CouponAgent } from '../../src/agents.ts';
import type { Catalog } from '../../src/catalog.ts';
import { ticketCategories, type Category } from '../../src/inventory.ts';
import CouponForm from './coupon-form';
import PaymentFields, { paymentFrom } from './payment-fields';
import { formatDate, request, type PanelProps } from './request.ts';

const money = new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' });

// Shown in place of the ticket type list when only season tickets can be issued.
const SeasonOnly = () => <div className="season-only">Ticket type<strong>✓ Season ticket</strong></div>;

export default function IssuePanel({ busy, run, onIssued }: Omit<PanelProps, 'setNotice'> & { onIssued: (reference: string) => void }) {
  const [catalog, setCatalog] = useState<Catalog | null>();
  const [office, setOffice] = useState<{ agents: CouponAgent[]; directSales: boolean }>();
  const [chosenSeller, setSeller] = useState<'us' | 'agent'>('agent');
  const [chosenType, setType] = useState<'daily' | 'season'>('daily');
  const [date, setDate] = useState('');
  const [category, setCategory] = useState<Category>('Gallery');
  const [quantity, setQuantity] = useState(1);
  const attempt = useRef<{ id: string; sale: string } | null>(null);

  const load = async () => {
    const [found, sellers] = await Promise.all([request<{ catalog: Catalog | null }>('/api/catalog'), request<{ agents: CouponAgent[]; directSales: boolean }>('/api/admin/sales?agents')]);
    setCatalog(found.catalog);
    setOffice(sellers);
  };
  const started = useRef(false);
  useEffect(() => {
    if (busy || started.current) return;
    started.current = true;
    void run(load);
  }, [busy]);

  const days = catalog?.days ?? [];
  const seller = office?.directSales ? chosenSeller : 'agent';
  const daily = catalog?.dailyTickets ?? false, type = daily ? chosenType : 'season';
  const day = days.find((item) => item.date === date) ?? days[0];
  const offer = (type === 'daily' ? day?.availability : catalog?.season)?.[category];
  const open = offer?.status === 'Available' && offer.pricePaise !== null;
  const total = open ? offer.pricePaise! * quantity : 0;

  function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!open) return;
    const form = new FormData(event.currentTarget);
    const sale = {
      type, category, quantity, date: type === 'daily' ? day.date : null, payment: paymentFrom(form),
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
      <p>{seller === 'agent' ? 'Gives a QR ticket to a person who already bought a printed coupon. The QR ticket is their confirmation and their entry at the gate.' : 'For an order from the website, open its draft in Bookings instead.'} Your account is saved with every ticket you issue.</p>
      {office?.directSales && <div className="print-modes" role="radiogroup" aria-label="Who sold the ticket">
        <label><input type="radio" name="seller" checked={seller === 'agent'} disabled={busy} onChange={() => setSeller('agent')} /><span>Sold by an agent<small>Choose the agent and the coupon number</small></span></label>
        <label><input type="radio" name="seller" checked={seller === 'us'} disabled={busy} onChange={() => setSeller('us')} /><span>Sold by us<small>No coupon, the customer pays us directly</small></span></label>
      </div>}
      {catalog && !days.length && <p>No match days are on sale.</p>}
      {catalog && office && days.length > 0 && seller === 'agent' && <CouponForm busy={busy} run={run} catalog={catalog} agents={office.agents} reload={load} onOpen={onIssued} />}
      {days.length > 0 && seller === 'us' && <form className="admin-form" onSubmit={issue}><fieldset disabled={busy}>
        <div className="admin-cols">
          <label>Customer name<input name="name" maxLength={120} required autoComplete="off" /></label>
          <label>Mobile number (WhatsApp)<input name="mobile" type="tel" maxLength={30} required autoComplete="off" /></label>
          <label>Email (optional)<input name="email" type="email" maxLength={254} autoComplete="off" /></label>
        </div>
        <div className="admin-cols">
          {daily ? <label>Ticket type<select value={type} onChange={(event) => setType(event.target.value as typeof type)}>
            <option value="daily">Daily ticket</option><option value="season">Season ticket</option></select></label> : <SeasonOnly />}
          {type === 'daily' && <label>Match day<select value={day.date} onChange={(event) => setDate(event.target.value)}>
            {days.map((item) => <option key={item.date} value={item.date}>{formatDate(item.date)}</option>)}</select></label>}
          <label>Category<select value={category} onChange={(event) => setCategory(event.target.value as Category)}>
            {ticketCategories.map((name) => <option key={name}>{name}</option>)}</select></label>
          <label>Tickets<input type="number" min={1} max={Math.min(99, offer?.remaining || 1)} required value={quantity || ''}
            onChange={(event) => setQuantity(Math.trunc(Number(event.target.value)))} /></label>
        </div>
        <p role="status">{open ? <>{offer.remaining} left · Total to receive <strong>{money.format(total / 100)}</strong></> : offer?.status ?? 'Sales Closed'}</p>
        <PaymentFields totalPaise={total} />
        <p>Issue tickets only after you have the cash or see the money in your own bank or UPI app.</p>
        <button type="submit" disabled={!open}>{busy ? 'Issuing…' : 'Payment received, issue tickets'}</button>
      </fieldset></form>}
    </section>
  );
}
