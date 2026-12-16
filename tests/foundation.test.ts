import assert from 'node:assert/strict';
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
