'use client';

import { useEffect, useRef, useState, type FormEvent } from 'react';
import { guestGates, passes, passGates, passNames, passRules, type GuestGate, type Pass } from '../../src/pass-names.ts';
import type { PassOffice } from '../../src/passes.ts';
import { formatDate, phone, request, type PanelProps } from './request.ts';

const api = '/api/admin/passes';
type Props = PanelProps & { onOpen: (reference: string) => void };

// Free passes that the committee gives out itself, without an agent, a coupon or a payment.
export default function PassesPanel({ busy, run, setNotice, onOpen }: Props) {
  const [office, setOffice] = useState<PassOffice>();
  const [pass, setPass] = useState<Pass>('ELITE');
  const [chosenGate, setGate] = useState<GuestGate>('Gallery');
  const [quantity, setQuantity] = useState(1);
  const [search, setSearch] = useState('');
  const attempt = useRef<{ id: string; details: string } | null>(null);

  const load = async () => setOffice(await request<PassOffice>(api));
  // Right after sign-in the page is still busy, so wait for it before the first load.
  const started = useRef(false);
  useEffect(() => {
    if (busy || started.current) return;
    started.current = true;
    void run(load);
  }, [busy]);

  const gates = passGates[pass], gate = gates.find((name) => name === chosenGate) ?? gates[0];

  function give(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const details = { pass, gate, quantity, name: form.get('name'), mobile: form.get('mobile') };
    // Sending the same details again after a lost reply returns the first passes instead of giving more.
    const key = JSON.stringify(details);
    if (attempt.current?.details !== key) attempt.current = { id: crypto.randomUUID(), details: key };
    const { id } = attempt.current;
    void run(async () => {
      const { reference } = await request<{ reference: string }>(api, 'POST', { id, ...details });
      attempt.current = null;
      onOpen(reference);
    });
  }

  if (!office) return <section className="admin-card"><h2>Free passes</h2><p>{busy ? 'Loading…' : 'The passes could not be loaded.'}</p>{!busy && <button type="button" onClick={() => void run(load)}>Try again</button>}</section>;
  const words = search.trim().toLowerCase(), digits = words.replace(/[\s()+-]/g, '');
  const rows = office.given.filter((row) => !words || [row.label, row.name, row.reference, passNames[row.pass], row.gate].some((text) => text.toLowerCase().includes(words)) || (digits && row.mobile.includes(digits)));
  const count = (kind: Pass, name: GuestGate) => office.given.filter((row) => row.pass === kind && row.gate === name).length;
  const left = (name: GuestGate) => Math.max(0, office.seats[name] - office.taken[name]);

  return <>
    <section className="admin-card">
      <h2>Give a free pass</h2>
      <p>For guests of the committee. There is no agent, coupon or payment. Only admins can give passes, and the list below shows who gave each one.</p>
      <p role="status">Guest seats left: {guestGates.map((name, index) => <span key={name}>{index > 0 && ' · '}{name} <strong>{left(name)}</strong> of {office.seats[name]}</span>)}</p>
      <form className="admin-form" onSubmit={give}><fieldset disabled={busy}>
        <div className="pass-kinds">{passes.map((kind) => <label className="admin-check" key={kind}>
          <input type="radio" name="pass" checked={pass === kind} onChange={() => setPass(kind)} /><span><strong>{passNames[kind]}</strong>{passRules[kind]} {passGates[kind].join(' or ')} gate.</span>
        </label>)}</div>
        <div className="admin-cols">
          <label>Gate<select value={gate} disabled={gates.length === 1} onChange={(event) => setGate(event.target.value as GuestGate)}>{gates.map((name) => <option key={name}>{name}</option>)}</select></label>
          <label>Number of passes<input type="number" min={1} max={20} required value={quantity || ''} onChange={(event) => setQuantity(Number(event.target.value))} /></label>
        </div>
        <label>Guest name<input name="name" required maxLength={120} autoComplete="off" /></label>
        <label>Mobile number<input name="mobile" type="tel" required maxLength={30} autoComplete="off" /></label>
        <p>Every person needs their own pass. Each pass takes one {gate} guest seat.</p>
        {left(gate) < quantity && <p className="admin-error">{left(gate) ? `Only ${left(gate)} ${gate} guest ${left(gate) === 1 ? 'seat is' : 'seats are'} left.` : `All ${gate} guest seats are given.`} You can raise the number below.</p>}
        <button type="submit" disabled={left(gate) < quantity}>Give {quantity > 1 ? `${quantity} × ` : ''}{passNames[pass]} for the {gate} gate</button>
      </fieldset></form>
    </section>
    <section className="admin-card">
      <h2>Guest seats</h2>
      <p>These seats are only for passes. They are added to the seats that are sold, so passes never take a seat from a coupon or ticket buyer. Check that the ground has room for both.</p>
      <form className="admin-form" key={JSON.stringify(office.seats)} onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget), gallery = Number(form.get('gallery')), chair = Number(form.get('chair'));
        void run(async () => { await request(api, 'PUT', { gallery, chair }); await load(); setNotice(`Guest seats saved: Gallery ${gallery}, Chair ${chair}.`); });
      }}><fieldset disabled={busy}>
        <div className="admin-cols">{guestGates.map((name) => <label key={name}>{name} guest seats<input name={name.toLowerCase()} type="number" min={0} max={5000} required defaultValue={office.seats[name]} /></label>)}</div>
        <button type="submit">Save guest seats</button>
      </fieldset></form>
    </section>
    <section className="admin-card">
      <h2>Passes given</h2>
      <p role="status">{passes.flatMap((kind) => passGates[kind].map((name) => `${passNames[kind]} ${name}: ${count(kind, name)}`)).join(' · ')}</p>
      {office.given.length > 0 && <label>Find by number, name or mobile<input type="search" maxLength={120} value={search} onChange={(event) => setSearch(event.target.value)} /></label>}
      {rows.length ? <div className="table-scroll"><table>
        <thead><tr><th>Pass</th><th>Gate</th><th>Number</th><th>Name</th><th>Mobile</th><th>Used</th><th>Given by</th></tr></thead>
        <tbody>{rows.map((row) => <tr key={row.serial}>
          <td>{passNames[row.pass]}{row.blocked && <small>Blocked</small>}</td>
          <td>{row.gate}</td>
          <th scope="row"><button type="button" className="plain" disabled={busy} aria-label={`Open pass ${row.serial}`} onClick={() => onOpen(row.reference)}>{row.label}</button></th>
          <td>{row.name}</td><td>{phone(row.mobile)}</td><td>{row.used.length ? row.used.map((day) => formatDate(day).replace(/ \d{4}$/, '')).join(', ') : 'Not yet'}</td><td>{row.staff ?? '–'}</td>
        </tr>)}</tbody>
      </table></div> : <p>{office.given.length ? 'No pass matches this search.' : 'No passes given yet.'}</p>}
      {rows.length > 0 && <p>Open a pass to send it on WhatsApp, download it, block it or cancel it.</p>}
    </section>
  </>;
}
