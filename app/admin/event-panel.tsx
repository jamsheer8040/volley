'use client';

import type { EventInfo } from '../../src/events.ts';
import { formatDate, request, type PanelProps } from './request.ts';

type Props = PanelProps & { live: EventInfo; real: EventInfo | null; superAdmin: boolean; onChanged: () => Promise<void> };
export const eventDates = ({ startDate, endDate }: EventInfo) => `${formatDate(startDate)} – ${formatDate(endDate)}`;

// Shows which event is on the website. Only a super admin can change it.
export default function EventPanel({ live, real, superAdmin, onChanged, busy, run, setNotice }: Props) {
  const change = (action: 'disable_test' | 'start_test') => void run(async () => {
    const { name } = await request<{ name: string }>('/api/admin/events', 'POST', { action });
    await onChanged();
    setNotice(action === 'disable_test' ? `The test event is disabled. The website now shows ${name}.` : `${name} is now on the website.`);
  });
  const test = live.kind === 'TEST';
  return (
    <section className="admin-card">
      <h2>Event on the website</h2>
      <p><strong>{live.name}</strong> · {eventDates(live)}</p>
      {test && real && <>
        <p>Next: <strong>{real.name}</strong> · {eventDates(real)}. It is hidden from customers until the test event is disabled.</p>
        {superAdmin ? <details className="reason">
          <summary>Disable test event</summary>
          <ul className="event-effects">
            <li>The website shows {real.name} straight away, and customers can buy any tickets that are open for sale.</li>
            <li>No more tickets can be issued for the test dates.</li>
            <li>Scanning a test ticket shows &quot;Test event disabled&quot;.</li>
            <li>Test bookings leave the bookings list. They stay saved in the database.</li>
          </ul>
          <p>Check the prices, seats and payment settings of {real.name} first.</p>
          <button type="button" disabled={busy} onClick={() => change('disable_test')}>Yes, disable the test event</button>
        </details> : <p>Only a super admin can disable the test event.</p>}
      </>}
      {superAdmin && real && <details className="reason">
        <summary>{test ? 'Restart the test event from today' : 'Start a test event'}</summary>
        <p>{test ? 'This starts a new test event for today and tomorrow. Tickets from the current test event stop working.'
          : `This takes ${real.name} off the website and shows a test event for today and tomorrow. It is not possible once ${real.name} has bookings.`}</p>
        <button type="button" disabled={busy} onClick={() => change('start_test')}>{test ? 'Yes, restart it' : 'Yes, start a test event'}</button>
      </details>}
    </section>
  );
}
