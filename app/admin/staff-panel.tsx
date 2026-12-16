'use client';

import { useEffect, useRef, useState } from 'react';
import type { StaffSales } from '../../src/manual-sales.ts';
import type { StaffMember } from '../../src/staff-accounts.ts';
import { request, type PanelProps } from './request.ts';

type Login = { email: string; password?: string };
const api = '/api/admin/staff';
const roles = { SUPER_ADMIN: 'Super admin', ADMIN: 'Admin', SCANNER: 'Gate scanner', ISSUER: 'Ticket issuer' };
const money = (paise: number) => new Intl.NumberFormat('en-IN', { style: 'currency', currency: 'INR' }).format(paise / 100);

export default function StaffPanel({ busy, run, setNotice }: PanelProps) {
  const [staff, setStaff] = useState<StaffMember[]>();
  const [login, setLogin] = useState<Login>();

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
      <p><strong>Gate scanner</strong> checks tickets at the gate only. <strong>Ticket issuer</strong> issues tickets after a payment is confirmed, but cannot see online customers, cancel tickets, or change prices and settings. <strong>Admin</strong> can do everything except manage admin accounts. Only the <strong>super admin</strong> can do that.</p>
      <form className="admin-search" onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const values = new FormData(form), email = values.get('email'), role = values.get('role');
        void run(async () => {
          setLogin(undefined);
          const created = await request<Login>(api, 'POST', { email, role });
          setLogin(created);
          setNotice(`Account created for ${created.email}.`);
          form.reset();
          await load();
        });
      }}>
        <label>Email address for signing in<input name="email" type="email" maxLength={254} required autoComplete="off" /></label>
        <label>Used for<select name="role" defaultValue="ISSUER"><option value="ISSUER">Ticket issuer</option><option value="SCANNER">Gate scanner</option>{me?.role === 'SUPER_ADMIN' && <option value="ADMIN">Admin</option>}</select></label>
        <button type="submit" disabled={busy}>Create account</button>
      </form>
      {login?.password && <div className="new-login" role="status">
        <p>Password for <strong>{login.email}</strong>. Write it down now, because it will not be shown again.</p>
        <code>{login.password}</code>
        <button type="button" onClick={() => setLogin(undefined)}>I have saved it</button>
      </div>}
      {staff && <ul className="admin-days">{staff.map((member) => <li key={member.id}>
        <div><strong>{member.email}</strong><span>{roles[member.role]}{member.id === me?.me ? ' (you)' : ''}</span></div>
        <div className="admin-actions"><span className={`admin-badge ${member.active ? '' : 'is-bad'}`}>{member.active ? 'On' : 'Off'}</span>
          {member.role !== 'SUPER_ADMIN' && (member.role !== 'ADMIN' || me?.role === 'SUPER_ADMIN') && <>
            <button type="button" disabled={busy} aria-label={`New password for ${member.email}`}
              onClick={() => change(member, 'password', `New password set for ${member.email}. They were signed out everywhere.`)}>New password</button>
            <button type="button" disabled={busy} aria-label={`Turn ${member.active ? 'off' : 'on'} ${member.email}`}
              onClick={() => change(member, member.active ? 'off' : 'on', `${member.email} is now ${member.active ? 'off and signed out' : 'on'}.`)}>Turn {member.active ? 'off' : 'on'}</button>
          </>}
        </div>
      </li>)}</ul>}
    </section>
    <section className="admin-card">
      <h2>Tickets issued by staff</h2>
      <p>Compare these totals with the cash handed over and your bank statement. Cancelled sales are not in the totals.</p>
      {sales && (sales.length ? <div className="table-scroll"><table>
        <thead><tr><th>Issued by</th><th>Bookings</th><th>Tickets</th><th>Cash</th><th>UPI</th><th>Bank</th><th>Cancelled</th></tr></thead>
        <tbody>{sales.map((row) => <tr key={row.staff}>
          <th scope="row">{row.staff}</th><td>{row.bookings}</td><td>{row.tickets}</td><td>{money(row.cashPaise)}</td><td>{money(row.upiPaise)}</td><td>{money(row.bankPaise)}</td>
          <td>{row.cancelled ? `${row.cancelled} (${money(row.cancelledPaise)})` : '0'}</td>
        </tr>)}</tbody>
      </table></div> : <p>No tickets have been issued by staff yet.</p>)}
    </section>
    </>
  );
}
