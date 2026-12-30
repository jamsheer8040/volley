'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { CouponAgent } from '../../src/agents.ts';
import type { Catalog } from '../../src/catalog.ts';
import { couponCategory } from '../../src/coupons.ts';
import AgentOptions from './agent-options';
import CouponTick from './coupon-tick';
import { phone, request, type PanelProps } from './request.ts';

type Props = Omit<PanelProps, 'setNotice'> & { catalog: Catalog; agents: CouponAgent[]; reload: () => Promise<void>; onOpen: (reference: string) => void };
const money = (paise: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(paise / 100);
const named = (coupons: number[]) => `${coupons.length === 1 ? 'Coupon' : 'Coupons'} ${coupons.join(', ')}`;
const nobody = { name: '', mobile: '' };

// Season tickets for the paper coupons an agent sold. The price comes from the coupon, so no amount is typed.
export default function CouponForm({ busy, run, catalog, agents, reload, onOpen }: Props) {
  const [agentId, setAgentId] = useState(0);
  const [bookId, setBookId] = useState(0);
  const [chosen, setChosen] = useState<number[]>([]);
  const [buyer, setBuyer] = useState(nobody);
  const [method, setMethod] = useState('cash');
  const [done, setDone] = useState<{ reference: string; text: string }>();
  const attempt = useRef<{ id: string; sale: string } | null>(null);
  const submit = useRef<HTMLButtonElement>(null);
  // A coupon with a saved buyer needs nothing else, so bring the button into view.
  const [ready, setReady] = useState(0);
  useEffect(() => { if (ready) submit.current?.scrollIntoView({ block: 'nearest' }); }, [ready]);

  if (!agents.length) return <p>No agent has a book yet. An admin can add them under Agents.</p>;
  const agent = agents.find(({ id }) => id === agentId);
  const book = agent?.books.find(({ id }) => id === bookId) ?? agent?.books[0];
  const category = book && couponCategory(book.pricePaise);
  const total = book ? money(chosen.length * book.pricePaise) : '';
  const saved = book?.buyers ?? {}, fromSaved = chosen.some((coupon) => saved[coupon]);
  const start = (nextAgent: number, nextBook: number) => { if (fromSaved) setBuyer(nobody); setAgentId(nextAgent); setBookId(nextBook); setChosen([]); setMethod('cash'); };
  const pick = (coupon: number) => {
    setDone(undefined);
    // One booking has one buyer, so a coupon of somebody else starts a new choice.
    const own = saved[coupon], same = JSON.stringify(own);
    const others = chosen.filter((other) => other !== coupon && JSON.stringify(saved[other]) === same);
    const next = chosen.includes(coupon) ? others : [...others, coupon].sort((a, b) => a - b);
    setChosen(next);
    if (own && next.length) { setBuyer({ name: own.name, mobile: phone(own.mobile) }); setReady(ready + 1); }
    else if (fromSaved) setBuyer(nobody);
  };

  function issue(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!book || !chosen.length) return;
    const element = event.currentTarget, form = new FormData(element), name = buyer.name.trim();
    const sale = { bookId: book.id, coupons: chosen, payment: { method, reference: form.get('reference'), amountPaise: chosen.length * book.pricePaise }, guest: {
      name, mobile: buyer.mobile, email: form.get('email'), expectedPricePaise: book.pricePaise, expectedDates: catalog.days.map(({ date }) => date),
    } };
    // Sending the same details again after a lost reply returns the first sale instead of making another.
    const key = JSON.stringify(sale);
    if (attempt.current?.sale !== key) attempt.current = { id: crypto.randomUUID(), sale: key };
    const { id } = attempt.current;
    void run(async () => {
      try {
        const { reference } = await request<{ reference: string }>('/api/admin/sales', 'POST', { ...sale, id });
        // Stays on this agent and book, ready for the next buyer.
        setDone({ reference, text: `${named(chosen)}: QR ticket ready for ${name}.` });
        setChosen([]);
        setMethod('cash');
        setBuyer(nobody);
        element.reset();
        await reload();
      } catch (failure) {
        await reload().catch(() => {});
        throw failure;
      }
    });
  }

  return <form className="admin-form" onSubmit={issue}><fieldset disabled={busy}>
    {done && <div className="new-login" role="status"><p><strong>{done.text}</strong></p>
      <div className="admin-links"><button type="button" onClick={() => onOpen(done.reference)}>Open to send or print</button><span>or tick the next coupon below.</span></div></div>}
    <div className="admin-cols">
      <label>Agent<select value={agentId} required onChange={(event) => { setDone(undefined); start(Number(event.target.value), 0); }}>
        <option value={0} disabled>Choose an agent</option>
        <AgentOptions agents={agents} />
      </select></label>
      {agent && book && <label>Book<select value={book.id} onChange={(event) => start(agentId, Number(event.target.value))}>
        {agent.books.map((item) => <option key={item.id} value={item.id}>{`${money(item.pricePaise)} ${couponCategory(item.pricePaise)} · Book ${item.number} (${item.first}–${item.last})`}</option>)}
      </select></label>}
    </div>
    {book && <>
      <p>Click the coupon number this buyer has. If a name is under it, everything is filled in, so just press the button below. Click more than one if the same person bought several. <strong>Sold</strong> means it is already marked as sold under Agents. <strong>QR</strong> means it already has its ticket.</p>
      <div className={Object.keys(saved).length ? 'coupon-grid has-names' : 'coupon-grid'}>{Array.from({ length: book.last - book.first + 1 }, (_, index) => book.first + index).map((coupon) =>
        <CouponTick key={coupon} coupon={coupon} booking={book.bookings[coupon]} note={book.sold.includes(coupon) ? 'Sold' : undefined} buyer={saved[coupon]?.name} checked={chosen.includes(coupon)} onChange={() => pick(coupon)} onOpen={onOpen} />)}</div>
      <div className="admin-cols">
        <label>Buyer name<input name="name" maxLength={120} required autoComplete="off" value={buyer.name} onChange={(event) => setBuyer({ ...buyer, name: event.target.value })} /></label>
        <label>Mobile number (WhatsApp)<input name="mobile" type="tel" maxLength={30} required autoComplete="off" value={buyer.mobile} onChange={(event) => setBuyer({ ...buyer, mobile: event.target.value })} /></label>
        <label>Email (optional)<input name="email" type="email" maxLength={254} autoComplete="off" /></label>
      </div>
      <div className="admin-cols">
        <div className="season-only">Ticket type<strong>✓ {category} season ticket</strong></div>
        <label>Received by<select value={method} onChange={(event) => setMethod(event.target.value)}>
          <option value="cash">Cash</option><option value="upi">UPI</option>
        </select></label>
        {method === 'upi' && <label>UPI reference, 12 digits (UTR)<input name="reference" required maxLength={40} autoComplete="off" inputMode="numeric" /></label>}
      </div>
      {method === 'upi' && <p>If {agent?.name} paid for several buyers in one UPI transfer, use the same number for each of them.</p>}
      <p role="status">{!chosen.length ? 'No coupon ticked yet.' : <>{named(chosen)} · <strong>{total}</strong>. Give the ticket only after you have received this money.</>}</p>
      <button ref={submit} type="submit" disabled={!chosen.length}>{busy ? 'Please wait…' : chosen.length ? `${total} received, give QR ticket` : 'Payment received, give QR ticket'}</button>
    </>}
  </fieldset></form>;
}
