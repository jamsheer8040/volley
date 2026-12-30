'use client';

import { useEffect, useRef, useState } from 'react';
import type { StaffSales } from '../../src/manual-sales.ts';
import type { StaffMember } from '../../src/staff-accounts.ts';
import { isCategory, ticketCategories, type Category } from '../../src/inventory.ts';
import { request, type PanelProps } from './request.ts';

type Login = { email: string; password?: string };
const api = '/api/admin/staff';
const roles = { SUPER_ADMIN: 'Super admin', ADMIN: 'Admin', SCANNER: 'Gate scanner', ISSUER: 'Ticket issuer' };
const money = (paise: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(paise / 100);

function GateChoice({ chosen = [] }: { chosen?: Category[] }) {
  return <fieldset className="gate-choice">
    <legend>Tickets allowed at this gate</legend>
    {ticketCategories.map((category) => <label key={category}><input type="checkbox" name="gate" value={category} defaultChecked={chosen.includes(category)} /> {category}</label>)}
    <small>Leave all empty to let the person choose the gate on the phone.</small>
  </fieldset>;
}
const gateOf = (form: HTMLFormElement) => new FormData(form).getAll('gate').filter(isCategory);
const gateText = (gate: Category[] | null) => gate ? gate.join(' + ') + ' gate' : 'Gate chosen on the phone';

export default function StaffPanel({ busy, run, setNotice }: PanelProps) {
  const [staff, setStaff] = useState<StaffMember[]>();
  const [login, setLogin] = useState<Login>();
  const [newRole, setNewRole] = useState('ISSUER');
  const [editing, setEditing] = useState<number>();

  const [me, setMe] = useState<{ me: number; role: StaffMember['role'] }>();
  const [sales, setSales] = useState<StaffSales[]>();

  const load = async () => {
    const [accounts, totals] = await Promise.all([request<{ staff: StaffMember[]; me: number; role: StaffMember['role'] }>(api), request<{ sales: StaffSales[] }>('/api/admin/sales')]);
    setStaff(accounts.staff);
    setMe(accounts);
    setSales(totals.sales);
  };
  // Right after sign-in the page is still busy, so wait for it before the first load.
  const started = useRef(false);
  useEffect(() => {
    if (busy || started.current) return;
    started.current = true;
    void run(load);
  }, [busy]);
  const change = (member: StaffMember, kind: 'on' | 'off' | 'password', message: string) => void run(async () => {
    setLogin(undefined);
    const result = await request<Login>(api, 'PATCH', { id: member.id, change: kind });
    if (result.password) setLogin(result);
    setNotice(message);
    await load();
  });

  return (
    <>
    <section className="admin-card">
      <h2>Staff accounts</h2>
      <p>Give each person their own account, so every entry and every issued ticket shows who did it.</p>
      <p><strong>Gate scanner</strong> checks tickets at the gate only. <strong>Ticket issuer</strong> handles WhatsApp orders and issues tickets, but cannot see online customers, cancel tickets, or change prices and settings. <strong>Admin</strong> can do everything except manage admin accounts. Only the <strong>super admin</strong> can do that.</p>
      <form className="admin-search" onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const values = new FormData(form), email = values.get('email'), role = values.get('role'), gate = gateOf(form);
        void run(async () => {
          setLogin(undefined);
          const created = await request<Login>(api, 'POST', { email, role, gate });
          setLogin(created);
          setNotice(`Account created for ${created.email}.`);
          form.reset();
          setNewRole('ISSUER');
          await load();
        });
      }}>
        <label>Email address for signing in<input name="email" type="email" maxLength={254} required autoComplete="off" /></label>
        <label>Used for<select name="role" value={newRole} onChange={(event) => setNewRole(event.target.value)}><option value="ISSUER">Ticket issuer</option><option value="SCANNER">Gate scanner</option>{me?.role === 'SUPER_ADMIN' && <option value="ADMIN">Admin</option>}</select></label>
        {newRole === 'SCANNER' && <GateChoice />}
        <button type="submit" disabled={busy}>Create account</button>
      </form>
      {login?.password && <div className="new-login" role="status">
        <p>Password for <strong>{login.email}</strong>. Write it down now, because it will not be shown again.</p>
        <code>{login.password}</code>
        <button type="button" onClick={() => setLogin(undefined)}>I have saved it</button>
      </div>}
      {staff && <ul className="admin-days">{staff.map((member) => <li key={member.id}>
        <div><strong>{member.email}</strong><span>{roles[member.role]}{member.id === me?.me ? ' (you)' : ''}{member.role === 'SCANNER' && ` · ${gateText(member.gate)}`}</span></div>
        <div className="admin-actions"><span className={`admin-badge ${member.active ? '' : 'is-bad'}`}>{member.active ? 'On' : 'Off'}</span>
          {member.role !== 'SUPER_ADMIN' && (member.role !== 'ADMIN' || me?.role === 'SUPER_ADMIN') && <>
            {member.role === 'SCANNER' && <button type="button" disabled={busy} aria-expanded={editing === member.id} aria-label={`Change gate for ${member.email}`}
              onClick={() => setEditing(editing === member.id ? undefined : member.id)}>Change gate</button>}
            <button type="button" disabled={busy} aria-label={`New password for ${member.email}`}
              onClick={() => change(member, 'password', `New password set for ${member.email}. They were signed out everywhere.`)}>New password</button>
            <button type="button" disabled={busy} aria-label={`Turn ${member.active ? 'off' : 'on'} ${member.email}`}
              onClick={() => change(member, member.active ? 'off' : 'on', `${member.email} is now ${member.active ? 'off and signed out' : 'on'}.`)}>Turn {member.active ? 'off' : 'on'}</button>
          </>}
        </div>
        {editing === member.id && <form className="gate-form" onSubmit={(event) => {
          event.preventDefault();
          const gate = gateOf(event.currentTarget);
          void run(async () => {
            await request(api, 'PATCH', { id: member.id, change: 'gate', gate });
            setEditing(undefined);
            setNotice(`${member.email}: ${gateText(gate.length ? gate : null)}.`);
            await load();
          });
        }}>
          <GateChoice chosen={member.gate ?? []} />
          <button type="submit" disabled={busy}>Save gate</button>
        </form>}
      </li>)}</ul>}
    </section>
    <section className="admin-card">
      <h2>Tickets issued by staff</h2>
      <p>Compare these totals with the cash handed over and your bank statement. Cancelled sales are not in the totals.{sales?.some((row) => row.agentPaise) && ' Money under “From agents” is for older tickets given before the agent paid. Collect it and add it under Agents.'}</p>
      {sales && (sales.length ? <div className="table-scroll"><table>
        <thead><tr><th>Issued by</th><th>Bookings</th><th>Tickets</th><th>Cash</th><th>UPI</th><th>Bank</th>{sales.some((row) => row.agentPaise) && <th>From agents</th>}<th>Cancelled</th></tr></thead>
        <tbody>{sales.map((row) => <tr key={row.staff}>
          <th scope="row">{row.staff}</th><td>{row.bookings}</td><td>{row.tickets}</td><td>{money(row.cashPaise)}</td><td>{money(row.upiPaise)}</td><td>{money(row.bankPaise)}</td>{sales.some((other) => other.agentPaise) && <td>{money(row.agentPaise)}</td>}
          <td>{row.cancelled ? `${row.cancelled} (${money(row.cancelledPaise)})` : '0'}</td>
        </tr>)}</tbody>
      </table></div> : <p>No tickets have been issued by staff yet.</p>)}
    </section>
    </>
  );
}
