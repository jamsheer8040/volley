'use client';

import { useEffect, useRef, useState } from 'react';
import type { StaffMember } from '../../src/staff-accounts.ts';
import { request, type PanelProps } from './request.ts';

type Login = { email: string; password?: string };
const api = '/api/admin/staff';

export default function StaffPanel({ busy, run, setNotice }: PanelProps) {
  const [staff, setStaff] = useState<StaffMember[]>();
  const [login, setLogin] = useState<Login>();

  const load = async () => setStaff((await request<{ staff: StaffMember[] }>(api)).staff);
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
    <section className="admin-card">
      <h2>Scanner accounts</h2>
      <p>Give each gate worker their own account, so every entry shows who allowed it. Scanner accounts see the name and mobile number on a ticket they scan, but cannot search bookings or see prices.</p>
      <form className="admin-search" onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const email = new FormData(form).get('email');
        void run(async () => {
          setLogin(undefined);
          const created = await request<Login>(api, 'POST', { email });
          setLogin(created);
          setNotice(`Scanner account created for ${created.email}.`);
          form.reset();
          await load();
        });
      }}>
        <label>Email address for signing in<input name="email" type="email" maxLength={254} required autoComplete="off" /></label>
        <button type="submit" disabled={busy}>Create scanner account</button>
      </form>
      {login?.password && <div className="new-login" role="status">
        <p>Password for <strong>{login.email}</strong>. Write it down now, because it will not be shown again.</p>
        <code>{login.password}</code>
        <button type="button" onClick={() => setLogin(undefined)}>I have saved it</button>
      </div>}
      {staff && <ul className="admin-days">{staff.map((member) => <li key={member.id}>
        <div><strong>{member.email}</strong><span>{member.role === 'ADMIN' ? 'Admin' : 'Scanner'}</span></div>
        <div className="admin-actions"><span className={`admin-badge ${member.active ? '' : 'is-bad'}`}>{member.active ? 'On' : 'Off'}</span>
          {member.role === 'SCANNER' && <>
            <button type="button" disabled={busy} aria-label={`New password for ${member.email}`}
              onClick={() => change(member, 'password', `New password set for ${member.email}. Their phones were signed out.`)}>New password</button>
            <button type="button" disabled={busy} aria-label={`Turn ${member.active ? 'off' : 'on'} ${member.email}`}
              onClick={() => change(member, member.active ? 'off' : 'on', `${member.email} is now ${member.active ? 'off and signed out' : 'on'}.`)}>Turn {member.active ? 'off' : 'on'}</button>
          </>}
        </div>
      </li>)}</ul>}
    </section>
  );
}
