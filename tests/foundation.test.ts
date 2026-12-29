import assert from 'node:assert/strict';
import { parseSerials, writeSerials } from '../src/serials.ts';
import { mapLink, ticketDates, ticketTexts } from '../src/ticket-design.ts';
import type { TicketSet } from '../src/tickets.ts';
import test from 'node:test';
import { hashPassword, verifyPassword } from '../src/password.ts';
import { eligibleSeasonDates, isCalendarDate, isClockTime, isTimeZone, type AdmissionDay } from '../src/schedule.ts';

test('validates real dates, clock times and tournament time zones', () => {
  assert.equal(isCalendarDate('2028-02-29'), true);
  assert.equal(isCalendarDate('2027-02-29'), false);
  assert.equal(isClockTime('24:00'), false);
  assert.equal(isTimeZone('Asia/Kolkata'), true);
  assert.equal(isTimeZone('Invalid/Zone'), false);
});

test('includes today until the cutoff in tournament local time and excludes cancelled dates', () => {
  const days: AdmissionDay[] = [
    { date: '2026-12-12', gateClose: '21:00', status: 'PUBLISHED' },
    { date: '2026-12-13', gateClose: null, status: 'PUBLISHED' },
    { date: '2026-12-14', gateClose: null, status: 'CANCELLED' },
  ];
  assert.deepEqual(eligibleSeasonDates(days, new Date('2026-12-12T15:29:59Z'), 'Asia/Kolkata'), [
    '2026-12-12', '2026-12-13',
  ]);
  assert.deepEqual(eligibleSeasonDates(days, new Date('2026-12-12T15:30:00Z'), 'Asia/Kolkata'), ['2026-12-13']);
  assert.deepEqual(eligibleSeasonDates(days, new Date('2026-12-13T18:30:00Z'), 'Asia/Kolkata'), []);
});

test('staff passwords use individual salts and reject incorrect credentials', async () => {
  const password = 'test passphrase example';
  const hash = await hashPassword(password);
  assert.notEqual(hash, await hashPassword(password));
  assert.equal(await verifyPassword(password, hash), true);
  assert.equal(await verifyPassword('wrong passphrase', hash), false);
  assert.equal(await verifyPassword(password), false);
});

test('ticket dates and texts fit the design', () => {
  assert.equal(ticketDates(['2027-01-02']), 'Sat, 2 Jan 2027');
  assert.equal(ticketDates(['2027-01-02', '2027-01-08']), '2-8 Jan 2027');
  assert.equal(ticketDates(['2027-01-30', '2027-02-02']), '30 Jan - 2 Feb 2027');
  assert.equal(ticketDates(['2026-12-30', '2027-01-02']), '30 Dec 2026 - 2 Jan 2027');
  const width = (value: string, _: unknown, size: number) => value.length * size * 0.6;
  const long = 'Averyveryverylongwordthatneverends '.repeat(6).trim();
  const set = {
    booking: { reference: 'SVSAMPLE22', name: long, tournament: long, venue: long, category: 'Gallery', type: 'season', dates: ['2027-01-02', '2027-01-08'], notes: [{ date: '2027-01-08', note: long }] },
    tickets: [{ number: 'SVSAMPLE22-01', serial: 80419, qr: 'sample', code: 'WMWMWM' }], days: [], unitPricePaise: 125000, test: true,
  } as unknown as TicketSet;
  const texts = ticketTexts(set, 0, { width, readable: (text) => text });
  assert.deepEqual(texts.filter(({ upwards }) => upwards).map(({ value }) => value), ['80419']);
  for (const { value, x, size, spacing = 0 } of texts.filter(({ upwards }) => !upwards)) {
    assert.ok(x + width(value, 0, size) + (value.length - 1) * spacing <= 528, value);
  }
});

test('the ticket opens the HBM Ground map link, or a search for another venue', () => {
  assert.equal(mapLink('HBM Ground, Nambamvayal'), 'https://maps.app.goo.gl/r7kKEPudH9VsnbWi9');
  assert.equal(mapLink('Hbm ground'), 'https://maps.app.goo.gl/r7kKEPudH9VsnbWi9');
  assert.equal(mapLink('Town Hall'), 'https://www.google.com/maps/search/?api=1&query=Town%20Hall');
});

test('ticket numbers can be typed as a list with ranges', () => {
  assert.deepEqual(parseSerials(' 8045, 8041 8050 - 8052,8041'), [8041, 8045, 8050, 8051, 8052]);
  assert.deepEqual(parseSerials(''), []);
  for (const bad of ['80a', '8042-8041', '1-999999999', '8041--8043', '-5']) assert.equal(parseSerials(bad), null, bad);
  assert.equal(writeSerials([8045, 8041, 8042, 8050, 8051, 8052]), '8041, 8042, 8045, 8050-8052');
});
