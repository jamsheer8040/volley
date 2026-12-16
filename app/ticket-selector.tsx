'use client';

import { useRef, useState } from 'react';
import type { Catalog } from '../src/catalog.ts';
import type { Category, OfferAvailability } from '../src/inventory.ts';
import CheckoutReview from './checkout-review';
import WhatsappOrder, { type WhatsappSettings } from './whatsapp-order';

const whatsappTicketLimit = 10;

const previewDays = [
  { weekday: 'Saturday', date: '2 Jan', event: 'Match day' },
  { weekday: 'Sunday', date: '3 Jan', event: 'Match day' },
  { weekday: 'Monday', date: '4 Jan', event: 'Match day' },
  { weekday: 'Tuesday', date: '5 Jan', event: 'Match day' },
  { weekday: 'Wednesday', date: '6 Jan', event: 'Match day' },
  { weekday: 'Thursday', date: '7 Jan', event: 'Match day' },
  { weekday: 'Friday', date: '8 Jan', event: 'Match day' },
];
const categories = [
  { name: 'Gallery', text: 'Feel the crowd. Live the game.', daily: 100, season: 250 },
  { name: 'Chair', text: 'Comfort meets the action.', daily: 200, season: 500 },
  { name: 'VIP', text: 'The premium courtside experience.', daily: 500, season: 1250 },
] as const;

const money = new Intl.NumberFormat('en-IN', {
  style: 'currency', currency: 'INR', minimumFractionDigits: 0, maximumFractionDigits: 2,
});
const weekdayFormat = new Intl.DateTimeFormat('en-GB', { weekday: 'long', timeZone: 'UTC' });
const dateFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const fullDateFormat = new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeZone: 'UTC' });

function CategoryIcon({ category }: { category: Category }) {
  const paths: Record<Category, string> = {
    Gallery: 'M3 20h18M4 20v-4h5v4m0 0v-8h5v8m0 0V6h6v14',
    Chair: 'M5 20v-8a2 2 0 0 1 4 0v3h6v-3a2 2 0 0 1 4 0v8M7 10V7a3 3 0 0 1 3-3h4a3 3 0 0 1 3 3v3M5 18h14',
    VIP: 'm3 7 4 4 5-6 5 6 4-4-2 12H5L3 7Zm2 8h14',
  };
  return <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d={paths[category]} /></svg>;
}

type Props = { catalog?: Catalog | null; checkoutEnabled?: boolean; whatsapp?: WhatsappSettings; testMode?: boolean };

export default function TicketSelector({ catalog, checkoutEnabled = false, whatsapp, testMode = false }: Props) {
  const [type, setType] = useState<'daily' | 'season'>('daily');
  const [day, setDay] = useState(0);
  const [selection, setSelection] = useState<{ category: Category; count: number }>();
  const [blockedCategory, setBlockedCategory] = useState<Category>();
  const [activeHold, setActiveHold] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const selected = categories.find(({ name }) => name === selection?.category);
  const count = selection?.count ?? 0;
  const preview = catalog === undefined;
  const days = preview ? previewDays : (catalog?.days ?? []).map(({ date, note }) => {
    const at = new Date(date);
    return { weekday: weekdayFormat.format(at), date: dateFormat.format(at), event: note ?? 'Match day' };
  });
  const availability = type === 'daily' ? catalog?.days[day]?.availability : catalog?.season;
  const options = categories.map((category) => {
    const offer: OfferAvailability = preview
      ? { pricePaise: category[type] * 100, remaining: 99, status: 'Available' }
      : availability?.[category.name] ?? { pricePaise: null, remaining: 0, status: 'Sales Closed' };
    return { ...category, offer };
  });
  const chosen = options.find(({ name }) => name === selected?.name);
  const total = ((chosen?.offer.pricePaise ?? 0) * count) / 100;
  const catalogDays = catalog?.days ?? [];
  const coveredDates = type === 'daily'
    ? catalogDays.slice(day, day + 1).map(({ date }) => date)
    : catalogDays.map(({ date }) => date);
  const dates = preview
    ? (type === 'daily' ? `${days[day].date} 2027 · ${days[day].event}` : '2–8 Jan 2027 · All match days')
    : type === 'daily' && catalogDays[day]
      ? fullDateFormat.format(new Date(catalogDays[day].date))
      : type === 'season' && catalogDays.length
        ? catalogDays.map(({ date }) => fullDateFormat.format(new Date(date))).join(' · ')
        : 'No match dates available';

  function clearSelection() {
    setSelection(undefined);
    setBlockedCategory(undefined);
  }

  function changeQuantity(category: Category, change: number, limit: number) {
    if (change > 0 && selection && category !== selection.category) {
      setBlockedCategory(category);
      return;
    }
    setBlockedCategory(undefined);
    setSelection((current) => {
      const quantity = (current?.category === category ? current.count : 0) + change;
      return quantity > 0 && limit > 0 ? { category, count: Math.min(quantity, limit) } : undefined;
    });
  }

  return (
    <section className="tickets" id="tickets" aria-labelledby="tickets-title">
      <div className="section-heading">
        <div><p className="eyebrow">Your matchday experience</p><h2 id="tickets-title">Grab your tickets<span>.</span></h2></div>
        <p className="preview-status">● {preview ? 'Booking preview' : 'Ticket availability'}</p>
      </div>
      <fieldset className="ticket-types" disabled={activeHold}>
        <legend className="sr-only">Ticket type</legend>
        <label><input type="radio" name="ticket-type" checked={type === 'daily'} onChange={() => { setType('daily'); clearSelection(); }} /><span>▦ Daily ticket</span></label>
        <label><input type="radio" name="ticket-type" checked={type === 'season'} onChange={() => { setType('season'); clearSelection(); }} /><span>✦ Season pass</span></label>
      </fieldset>
      <fieldset className="dates" id="schedule" disabled={activeHold}>
        <legend className="sr-only">Match days</legend>
        {days.map(({ weekday, date, event }, index) => type === 'daily' ? (
          <label className="date-choice" key={date}>
            <input type="radio" name="match-day" checked={index === day} onChange={() => { setDay(index); clearSelection(); }} />
            <span className="date-card"><small>{weekday}</small><strong>{date}</strong><span>{event}</span></span>
          </label>
        ) : (
          <div className="date-card season-date" key={date}>
            <small>{weekday}</small><strong>{date}</strong><span>{event}</span>
          </div>
        ))}
      </fieldset>
      <div className="booking-grid">
        <div className="options">
          {options.map((category) => {
            const quantity = selection?.category === category.name ? count : 0;
            const { offer } = category;
            const limit = Math.min(offer.remaining, whatsapp ? whatsappTicketLimit : 99);
            return <article className={`option ${category.name.toLowerCase()}`} key={category.name}>
              <span className="category-icon"><CategoryIcon category={category.name} /></span>
              <div className="option-info">
                <h3>{category.name}{category.name === 'VIP' && ' ✦'}</h3><p>{category.text}</p>
                {offer.pricePaise !== null && <div className="price"><strong>{money.format(offer.pricePaise / 100)}</strong> <small>/ {type === 'daily' ? 'ticket' : 'pass'}</small></div>}
                {offer.status !== 'Available' && <p><strong>{offer.status}</strong></p>}
              </div>
              <div className="quantity">
                <button type="button" aria-label={`Remove one ${category.name} ticket`} disabled={activeHold || quantity === 0} onClick={() => changeQuantity(category.name, -1, limit)}>−</button>
                <span aria-label={`${category.name} quantity`}>{quantity}</span>
                <button type="button" aria-label={`Add one ${category.name} ticket`} disabled={activeHold || quantity >= limit} onClick={() => changeQuantity(category.name, 1, limit)}>+</button>
              </div>
              {blockedCategory === category.name && selection && (
                <p className="category-warning" role="alert">
                  Mixed ticket categories cannot be purchased together. Remove your {selection.category} selection to choose {category.name}.
                </p>
              )}
            </article>;
          })}
          <div className="group-note"><span aria-hidden="true">✳</span><div><strong>Bring your squad!</strong><p>Eligible group offers apply automatically when sales open.</p></div></div>
          <p className="entry-note">One entry per eligible day. All sales are final.</p>
        </div>
        <aside className="booking" aria-labelledby="booking-title">
          <h3 id="booking-title">Your booking <small>({count})</small></h3>
          <div className="booking-event"><strong>{catalog?.tournament.name ?? 'Above the net.'}</strong><span>{dates}{(preview || catalog) && <><br />{catalog?.tournament.venue ?? 'HBM Ground, Nambamvayal'}</>}</span></div>
          <div className="booking-lines" aria-live="polite">
            {selected ? <p>{count} × {selected.name} {type === 'daily' ? 'daily ticket' : 'season pass'}<strong>{money.format(total)}</strong></p> : <p>Select your tickets to get started.</p>}
          </div>
          <p className="eyebrow">Total payable</p>
          <p className="total" aria-live="polite">{money.format(total)}</p>
          <button type="button" className="checkout" disabled={!count} onClick={() => dialog.current?.showModal()}>{activeHold ? 'View reservation' : 'Get your tickets'} <span aria-hidden="true">↗</span></button>
          <p className="booking-note">{preview ? 'Sample prices · Payments are not enabled' : !checkoutEnabled ? 'Checkout is not open yet' : testMode ? 'Test reservations only' : whatsapp ? `Order on WhatsApp · Up to ${whatsappTicketLimit} tickets` : 'You pay on the next page'}</p>
        </aside>
      </div>
      <dialog ref={dialog} aria-labelledby="review-title">
        {whatsapp && checkoutEnabled && catalog ? <WhatsappOrder key={JSON.stringify([type, day, selection?.category, count])}
          settings={whatsapp} event={catalog.tournament.name} type={type} category={selection?.category} quantity={count}
          unitPricePaise={chosen?.offer.pricePaise ?? 0} displayDates={dates} testMode={testMode} /> : <CheckoutReview key={JSON.stringify([type, day, selection?.category, count])}
          enabled={checkoutEnabled} testMode={testMode} type={type} category={selection?.category} quantity={count}
          unitPricePaise={chosen?.offer.pricePaise ?? 0} coveredDates={coveredDates}
          displayDates={dates} onHoldChange={setActiveHold} />}
      </dialog>
    </section>
  );
}
