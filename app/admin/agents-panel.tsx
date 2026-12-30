'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { Agent, AgentData, Book, Leader } from '../../src/agents.ts';
import { couponCategory, couponTypes } from '../../src/coupons.ts';
import CouponTick from './coupon-tick';
import { phone, request, type PanelProps } from './request.ts';

const api = '/api/admin/agents';
const money = (paise: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR', maximumFractionDigits: 0 }).format(paise / 100);
const plural = (count: number, one: string) => `${count} ${one}${count === 1 ? '' : 's'}`;
const sum = <T,>(rows: T[], value: (row: T) => number) => rows.reduce((total, row) => total + value(row), 0);

function fields(form: HTMLFormElement) {
  const values: Record<string, FormDataEntryValue> = {};
  new FormData(form).forEach((value, name) => { values[name] = value; });
  return values;
}

function totals(books: Book[], payments: { amountPaise: number }[]) {
  const soldPaise = sum(books, (book) => book.sold.length * book.pricePaise), receivedPaise = sum(payments, ({ amountPaise }) => amountPaise);
  return { given: sum(books, (book) => book.last - book.first + 1), sold: sum(books, (book) => book.sold.length), issued: sum(books, (book) => book.issued.length), soldPaise, receivedPaise, duePaise: soldPaise - receivedPaise };
}
type Totals = ReturnType<typeof totals>;

function Status({ of }: { of: Totals }) {
  if (!of.sold && !of.receivedPaise) return <span className="admin-badge">Pending</span>;
  if (of.duePaise > 0) return <span className="admin-badge is-bad">{money(of.duePaise)} due</span>;
  return of.duePaise < 0 ? <span className="admin-badge is-bad">{money(-of.duePaise)} extra</span> : <span className="admin-badge is-good">Paid</span>;
}

function Figures({ of }: { of: Totals }) {
  return <dl className="agent-figures">
    <div><dt>Coupons given</dt><dd>{of.given}</dd></div>
    <div><dt>Sold</dt><dd>{of.sold}</dd></div>
    <div><dt>QR tickets given</dt><dd>{of.issued}</dd></div>
    <div><dt>Sold value</dt><dd>{money(of.soldPaise)}</dd></div>
    <div><dt>Money received</dt><dd>{money(of.receivedPaise)}</dd></div>
    <div><dt>{of.duePaise < 0 ? 'Extra received' : 'Still due'}</dt><dd>{money(Math.abs(of.duePaise))}</dd></div>
  </dl>;
}

type Change = (body: object, message: string, after?: () => void) => void;

function CouponBook({ book, busy, change, onOpen }: { book: Book; busy: boolean; change: Change; onOpen: (reference: string) => void }) {
  const [sold, setSold] = useState(() => new Set(book.sold));
  const coupons = Array.from({ length: book.last - book.first + 1 }, (_, index) => book.first + index);
  const added = coupons.filter((coupon) => sold.has(coupon) && !book.sold.includes(coupon));
  const removed = book.sold.filter((coupon) => !sold.has(coupon));
  const saved = (coupon: number) => ({ name: book.buyers[coupon]?.name ?? '', mobile: phone(book.buyers[coupon]?.mobile ?? null) });
  const [typed, setTyped] = useState<Record<number, { name: string; mobile: string }>>({});
  const buyerOf = (coupon: number) => typed[coupon] ?? saved(coupon);
  const named = (coupon: number) => Boolean(buyerOf(coupon).name.trim() || buyerOf(coupon).mobile.trim());
  const buyers = coupons.map((coupon) => ({ coupon, name: buyerOf(coupon).name.trim(), mobile: buyerOf(coupon).mobile.trim() }))
    .filter(({ coupon, name, mobile }) => name !== saved(coupon).name || mobile !== saved(coupon).mobile);
  const unsaved = added.length + removed.length + buyers.length > 0;
  const write = (coupon: number, change: { name?: string; mobile?: string }) => {
    setTyped({ ...typed, [coupon]: { ...buyerOf(coupon), ...change } });
    // A coupon with a buyer is a sold coupon.
    if ((change.name ?? change.mobile)?.trim()) setSold(new Set(sold).add(coupon));
  };
  const title = `${money(book.pricePaise)} ${couponCategory(book.pricePaise) ?? ''} · Book ${book.number}`;
  return <fieldset className="coupon-book" disabled={busy}>
    <legend>{title}</legend>
    <p>Coupons {book.first}–{book.last} · {sold.size} of {coupons.length} sold{book.issued.length > 0 && ` · ${book.issued.length} with a QR ticket`}</p>
    <div className="coupon-rows">{coupons.map((coupon) => <div key={coupon} className="coupon-grid"><CouponTick coupon={coupon} booking={book.bookings[coupon]} checked={sold.has(coupon)} locked={named(coupon)} onOpen={onOpen} onChange={() => {
      const next = new Set(sold);
      if (!next.delete(coupon)) next.add(coupon);
      setSold(next);
    }} />
      {book.bookings[coupon] ? <p>{[saved(coupon).name, saved(coupon).mobile].filter(Boolean).join(' · ')}</p> : <>
        <input aria-label={`Buyer name for coupon ${coupon}`} placeholder="Buyer name" maxLength={120} autoComplete="off" value={buyerOf(coupon).name} onChange={(event) => write(coupon, { name: event.target.value })} />
        <input aria-label={`Mobile number for coupon ${coupon}`} placeholder="Mobile number" type="tel" maxLength={30} autoComplete="off" value={buyerOf(coupon).mobile} onChange={(event) => write(coupon, { mobile: event.target.value })} />
      </>}
    </div>)}</div>
    <div className="admin-links">
      <button type="button" disabled={!unsaved} onClick={() => change({ action: 'sold', bookId: book.id, added, removed, buyers }, `${title} saved.`)}>Save this book</button>
      <button type="button" className="plain" onClick={() => setSold(new Set(sold.size === coupons.length ? coupons.filter((coupon) => book.bookings[coupon] || named(coupon)) : coupons))}>{sold.size === coupons.length ? 'Untick all' : 'Tick all'}</button>
      {!book.sold.length && <button type="button" className="plain" onClick={() => { if (confirm(`Remove ${title} from this agent?`)) change({ action: 'removeBook', id: book.id }, `${title} removed.`); }}>Remove book</button>}
      {unsaved && <span className="bad-text">Not saved yet</span>}
    </div>
  </fieldset>;
}

export default function AgentsPanel({ busy, run, setNotice, onOpen }: PanelProps & { onOpen: (reference: string) => void }) {
  const [data, setData] = useState<AgentData>();
  const [search, setSearch] = useState('');
  const [openId, setOpenId] = useState<number>();
  const paymentId = useRef('');

  // Right after sign-in the page is still busy, so wait for it before the first load.
  const started = useRef(false);
  useEffect(() => {
    if (busy || started.current) return;
    started.current = true;
    void run(async () => setData(await request<AgentData>(api)));
  }, [busy]);

  const change: Change = (body, message, after) => void run(async () => {
    setData(await request<AgentData>(api, 'POST', body));
    after?.();
    setNotice(message);
  });
  // Sends one form. It is emptied only when the change was saved.
  const send = (body: (values: Record<string, FormDataEntryValue>) => object, message: string, after?: () => void) => (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    change(body(fields(form)), message, () => { form.reset(); after?.(); });
  };

  if (!data) return <section className="admin-card"><h2>Agents</h2><p>Loading…</p></section>;
  const booksOf = (agent: Agent) => data.books.filter((book) => book.agentId === agent.id);
  const paymentsOf = (agent: Agent) => data.payments.filter((payment) => payment.agentId === agent.id);
  const leaderChoice = (chosen?: number) => <label>Team leader<select name="leaderId" defaultValue={chosen} required>
    {data.leaders.map((leader) => <option key={leader.id} value={leader.id}>{leader.name}</option>)}
  </select></label>;
  const person = (who?: Leader) => <>
    <label>Name<input name="name" maxLength={100} defaultValue={who?.name} required autoComplete="off" /></label>
    <label>Mobile number<input name="mobile" type="tel" maxLength={30} defaultValue={phone(who?.mobile ?? null)} autoComplete="off" /></label>
  </>;

  const open = data.agents.find((agent) => agent.id === openId);
  if (open) {
    const books = booksOf(open), payments = paymentsOf(open), of = totals(books, payments);
    return <>
      <section className="admin-card">
        <button type="button" className="plain" onClick={() => setOpenId(undefined)}>← All agents</button>
        <h2>{open.name} <Status of={of} /></h2>
        <p>Team leader: {data.leaders.find((leader) => leader.id === open.leaderId)?.name} · {open.mobile ? <a className="admin-link" href={'tel:' + open.mobile}>{phone(open.mobile)}</a> : <span className="bad-text">No mobile number</span>}</p>
        <Figures of={of} />
        <details className="reason"><summary>Change name, number or team leader</summary>
          <form key={JSON.stringify(open)} onSubmit={(event) => {
            event.preventDefault();
            const { name, mobile, leaderId } = fields(event.currentTarget);
            change({ action: 'agent', id: open.id, name, mobile, leaderId: Number(leaderId) }, 'Agent saved.');
          }}>{person(open)}{leaderChoice(open.leaderId)}<button type="submit" disabled={busy}>Save agent</button></form>
        </details>
        {!books.length && !payments.length && <button type="button" className="plain" disabled={busy} onClick={() => { if (confirm(`Remove ${open.name}?`)) change({ action: 'removeAgent', id: open.id }, `${open.name} removed.`, () => setOpenId(undefined)); }}>Remove agent</button>}
      </section>
      <section className="admin-card">
        <h2>Books and coupons</h2>
        <p>Tick the coupons this agent has sold, then save each book. If you also type the <strong>buyer&rsquo;s name and mobile number</strong>, anyone who issues tickets can later give the QR ticket by clicking that coupon. A coupon marked QR already has its ticket from <strong>Issue tickets</strong>, so it is counted for you. Tap it to open the ticket.</p>
        {books.map((book) => <CouponBook key={JSON.stringify(book)} book={book} busy={busy} change={change} onOpen={onOpen} />)}
        <details className="reason" open={!books.length}><summary>Give another book</summary>
          <form onSubmit={send(({ price, number, first, last }) => ({ action: 'book', agentId: open.id, price: Number(price), number: Number(number), first: Number(first), last: Number(last) }), 'Book added.')}>
            <label>Coupon<select name="price" required>{couponTypes.map(({ pricePaise, category }) => <option key={pricePaise} value={pricePaise / 100}>{`${money(pricePaise)} ${category} season`}</option>)}</select></label>
            <label>Book number<input name="number" type="number" min="1" step="1" required /></label>
            <label>First coupon number<input name="first" type="number" min="1" step="1" required /></label>
            <label>Last coupon number<input name="last" type="number" min="1" step="1" required /></label>
            <button type="submit" disabled={busy}>Add book</button>
          </form>
        </details>
      </section>
      <section className="admin-card">
        <h2>Money received</h2>
        <p>When a QR ticket is given, its money is added here by itself.</p>
        <details className="reason"><summary>Add money by hand</summary>
        <p>Only for a coupon that will not get a QR ticket, or a ticket given earlier without payment. Otherwise the same money is counted twice.</p>
        <form onSubmit={send(({ amount, note }) => ({ action: 'payment', id: paymentId.current ||= crypto.randomUUID(), agentId: open.id, amount: Number(amount), note }), 'Payment saved.', () => { paymentId.current = ''; })}>
          <label>Amount (₹)<input name="amount" type="number" min="1" step="1" required /></label>
          <label>Note, for example cash or UPI number<input name="note" maxLength={120} autoComplete="off" /></label>
          <button type="submit" disabled={busy}>Save payment</button>
        </form></details>
        {payments.length ? <ul className="admin-days">{payments.map((payment) => <li key={payment.id}>
          <div><strong>{money(payment.amountPaise)}</strong><span>{new Date(payment.receivedAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Kolkata' })} · {payment.staff}{payment.note && ` · ${payment.note}`}{payment.booking && ` · with ticket ${payment.booking}`}</span></div>
          {payment.booking ? <button type="button" className="plain" onClick={() => onOpen(payment.booking!)}>Open booking</button> : <button type="button" className="plain" disabled={busy} aria-label={`Remove payment of ${money(payment.amountPaise)}`} onClick={() => { if (confirm(`Remove the payment of ${money(payment.amountPaise)}?`)) change({ action: 'removePayment', id: payment.id }, 'Payment removed.'); }}>Remove</button>}
        </li>)}</ul> : <p>No money received yet.</p>}
      </section>
    </>;
  }

  const words = search.trim().toLowerCase(), asNumber = /^\d{1,6}$/.test(words) ? Number(words) : 0;
  const matches = (agent: Agent, leader: Leader) => !words || [agent.name, leader.name, agent.mobile ?? ''].some((text) => text.toLowerCase().includes(words))
    || booksOf(agent).some((book) => book.number === asNumber || (book.first <= asNumber && book.last >= asNumber));
  const teams = data.leaders.map((leader) => ({ leader, agents: data.agents.filter((agent) => agent.leaderId === leader.id) }))
    .map((team) => ({ ...team, shown: team.agents.filter((agent) => matches(agent, team.leader)) })).filter(({ shown }) => !words || shown.length);
  // "3, 4 (21–40)" for each price.
  const bookText = (books: Book[]) => [...new Set(books.map(({ pricePaise }) => pricePaise))].map((price) => {
    const group = books.filter((book) => book.pricePaise === price);
    const ranges = group.reduce<[number, number][]>((list, { first, last }) => {
      const previous = list.at(-1);
      if (previous && previous[1] + 1 === first) previous[1] = last; else list.push([first, last]);
      return list;
    }, []);
    return { price, text: `${group.length > 1 ? 'Books' : 'Book'} ${group.map(({ number }) => number).join(', ')}`, coupons: ranges.map((range) => range.join('–')).join(', ') };
  });

  return <>
    <section className="admin-card">
      <h2>Agents</h2>
      <p>Tap an agent&rsquo;s name to mark sold coupons and money received. ₹1,000 coupons are Gallery season tickets and ₹1,500 coupons are Chair season tickets. The scanner cannot read the paper coupon, so issue the buyer a QR ticket under <strong>Issue tickets</strong>.</p>
      {data.leaders.length > 0 && <>
        <p>{plural(data.leaders.length, 'team leader')} · {plural(data.agents.length, 'agent')} · {plural(data.books.length, 'book')}</p>
        <Figures of={totals(data.books, data.payments)} />
        <div className="admin-search"><label>Find by name, mobile, book or coupon number<input type="search" value={search} onChange={(event) => setSearch(event.target.value)} autoComplete="off" /></label></div>
      </>}
      {!data.leaders.length && <form className="admin-form" onSubmit={(event) => {
        event.preventDefault();
        const file = new FormData(event.currentTarget).get('file') as File;
        void run(async () => {
          setData(await request<AgentData>(api, 'POST', { action: 'load', text: await file.text() }));
          setNotice('The agent list is loaded.');
        });
      }}><fieldset disabled={busy}>
        <label>Load the agent list from a CSV file<input name="file" type="file" accept=".csv,text/csv" required /></label>
        <p>One line per book: leader, agent, mobile, price, book, first coupon, last coupon.</p>
        <button type="submit">Load list</button>
      </fieldset></form>}
      <details className="reason"><summary>Add a team leader</summary>
        <form onSubmit={send(({ name, mobile }) => ({ action: 'leader', name, mobile }), 'Team leader added.')}>{person()}<button type="submit" disabled={busy}>Add team leader</button></form>
      </details>
      {data.leaders.length > 0 && <details className="reason"><summary>Add an agent</summary>
        <form onSubmit={send(({ name, mobile, leaderId }) => ({ action: 'agent', name, mobile, leaderId: Number(leaderId) }), 'Agent added. Open the agent to give a book.')}>{person()}{leaderChoice()}<button type="submit" disabled={busy}>Add agent</button></form>
      </details>}
    </section>
    {words && !teams.length && <section className="admin-card"><p>Nobody matches “{search.trim()}”.</p></section>}
    {teams.map(({ leader, agents, shown }) => {
      const of = totals(agents.flatMap(booksOf), agents.flatMap(paymentsOf));
      return <section className="admin-card" key={leader.id}>
        <h2>{leader.name}</h2>
        <p>Team leader{leader.mobile && ` · ${phone(leader.mobile)}`} · {plural(agents.length, 'agent')} · {of.sold} of {of.given} coupons sold · {money(of.receivedPaise)} received</p>
        {shown.length > 0 && <div className="table-scroll"><table className="agent-table">
          <thead><tr><th>Agent</th><th>Books and coupons</th><th>Sold</th><th>Received</th><th>Status</th></tr></thead>
          <tbody>{shown.map((agent) => {
            const books = booksOf(agent), mine = totals(books, paymentsOf(agent));
            return <tr key={agent.id}>
              <th scope="row"><button type="button" className="plain" disabled={busy} onClick={() => { paymentId.current = ''; setOpenId(agent.id); scrollTo(0, 0); }}>{agent.name}</button><small className={agent.mobile ? '' : 'bad-text'}>{phone(agent.mobile) || 'No mobile number'}</small></th>
              <td>{bookText(books).map(({ price, text, coupons }) => <div key={price}>{money(price)} {couponCategory(price)} · {text}<small>Coupons {coupons}</small></div>)}{!books.length && 'No books'}</td>
              <td>{mine.sold} of {mine.given}<small>{money(mine.soldPaise)}</small>{mine.sold > mine.issued && <small className="bad-text">{mine.sold - mine.issued} without QR</small>}</td>
              <td>{money(mine.receivedPaise)}</td>
              <td><Status of={mine} /></td>
            </tr>;
          })}</tbody>
        </table></div>}
        <details className="reason"><summary>Change team leader's name or number</summary>
          <form key={JSON.stringify(leader)} onSubmit={(event) => {
            event.preventDefault();
            const { name, mobile } = fields(event.currentTarget);
            change({ action: 'leader', id: leader.id, name, mobile }, 'Team leader saved.');
          }}>{person(leader)}<button type="submit" disabled={busy}>Save team leader</button></form>
          {!agents.length && <button type="button" className="plain" disabled={busy} onClick={() => { if (confirm(`Remove ${leader.name}?`)) change({ action: 'removeLeader', id: leader.id }, `${leader.name} removed.`); }}>Remove team leader</button>}
        </details>
      </section>;
    })}
  </>;
}
