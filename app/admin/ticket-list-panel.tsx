'use client';

import { useEffect, useRef, useState } from 'react';
import type { CouponAgent } from '../../src/agents.ts';
import { passNames } from '../../src/pass-names.ts';
import type { ListedTicket } from '../../src/ticket-list.ts';
import AgentOptions from './agent-options';
import { formatDate, phone, request, type PanelProps } from './request.ts';

const api = '/api/admin/ticket-list';
type Props = PanelProps & { onOpen: (reference: string) => void };

// One line for every ticket given, so a ticket, its buyer, the paper coupon and the agent can be matched.
export default function TicketListPanel({ busy, run, setNotice, onOpen }: Props) {
  const [tickets, setTickets] = useState<ListedTicket[]>();
  const [agents, setAgents] = useState<CouponAgent[]>([]);
  const [agent, setAgent] = useState(0);
  const [search, setSearch] = useState('');
  const [made, setMade] = useState('');

  const load = async () => {
    setTickets((await request<{ tickets: ListedTicket[] }>(api)).tickets);
    setMade(new Date().toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short' }));
  };
  // Right after sign-in the page is still busy, so wait for it before the first load.
  const started = useRef(false);
  useEffect(() => {
    if (busy || started.current) return;
    started.current = true;
    void run(async () => {
      setAgents((await request<{ agents: CouponAgent[] }>('/api/admin/sales?agents')).agents);
      await load();
    });
  }, [busy]);

  const words = search.trim().toLowerCase(), digits = words.replace(/[\s()+-]/g, '');
  const rows = tickets?.filter((row) => (!agent || row.agentId === agent) && (!words
    || [row.label, row.name, row.coupon, row.agent, row.reference].some((text) => text?.toLowerCase().includes(words)) || (digits && row.mobile.includes(digits)))) ?? [];
  const kind = ({ pass, category }: ListedTicket) => pass ? passNames[pass] : category;
  const count = (name: string) => rows.filter((row) => kind(row) === name).length;
  // A COMPLIMENTARY PASS that was used has no other day left to tick.
  const canTick = (row: ListedTicket, day: string) => !row.blocked && row.days.includes(day) && (row.pass !== 'VIP' || !row.entered.length || row.entered.includes(day));
  const seats = [...new Set(rows.map(kind))].map((category) => `${category} ${count(category)}`).join(' · ');

  const days = [...new Set(tickets?.flatMap((row) => row.days))].sort();

  return <>
    <section className="admin-card no-print">
      <h2>Ticket list</h2>
      <p>Every ticket given, with its buyer, coupon and agent. It is up to date each time you open it. Cancelled tickets are left out.</p>
      <p>The printout also has a box for each match day, so entries can be ticked by hand. Days that were already scanned are ticked. It has full mobile numbers, so keep it with the office.</p>
      <div className="admin-search">
        <label>Find by ticket number, name, mobile, coupon or agent<input type="search" maxLength={120} value={search} onChange={(event) => setSearch(event.target.value)} /></label>
        <label>Agent<select value={agent} onChange={(event) => setAgent(Number(event.target.value))}><option value={0}>All agents</option><AgentOptions agents={agents} /></select></label>
      </div>
      <div className="admin-links">
        <a href={`${api}?csv${agent ? '&agent=' + agent : ''}`} download>{agent ? 'Download this agent’s tickets for Excel (CSV)' : 'Download all for Excel (CSV)'}</a>
        <button type="button" disabled={busy || !rows.length} onClick={() => window.print()}>Print or save as PDF</button>
        <button type="button" disabled={busy} onClick={() => void run(async () => { await load(); setNotice('The list is up to date.'); })}>Refresh</button>
      </div>
    </section>
    {tickets && <section className="admin-card gate-sheet master-list">
      <h2>{agent ? agents.find(({ id }) => id === agent)?.name : 'All tickets'}</h2>
      <p role="status">{rows.length} {rows.length === 1 ? 'ticket' : 'tickets'}{seats && ` · ${seats}`} · Made {made}</p>
      {rows.length ? <div className="table-scroll"><table>
        <thead><tr><th>Ticket</th><th>Buyer name</th><th>Mobile</th><th>Coupon</th><th>Secret code</th><th>Agent</th>{days.map((day) => <th className="print-only" key={day}>{formatDate(day).replace(/ \d{4}$/, '')}</th>)}</tr></thead>
        <tbody>{rows.map((row) => <tr key={row.serial}>
          <th scope="row"><button type="button" className="plain" disabled={busy} aria-label={`Open ticket ${row.serial}`} onClick={() => onOpen(row.reference)}>{row.serial}</button>{row.pass && <small>{passNames[row.pass]}</small>}{row.blocked && <small>Blocked</small>}</th>
          <td>{row.name}</td><td>{phone(row.mobile)}</td><td>{row.coupon ?? '–'}</td><td>{row.label}</td><td>{row.agent ?? '–'}</td>
          {days.map((day) => <td className="print-only" key={day}>{canTick(row, day) && <span className="tick-box">{row.entered.includes(day) ? '✓' : ''}</span>}</td>)}
        </tr>)}</tbody>
      </table></div> : <p>{tickets.length ? 'No ticket matches this search.' : 'No tickets given yet.'}</p>}
    </section>}
  </>;
}
