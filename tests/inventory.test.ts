import assert from 'node:assert/strict';
import test from 'node:test';
import { dailyAvailability, seasonAvailability, type DayInventory } from '../src/inventory.ts';
import { holdExpiration } from '../src/hold-rules.ts';
import type { AdmissionDay } from '../src/schedule.ts';

const gallery: DayInventory = {
  category: 'Gallery', capacity: 12, printedReserved: 4, pricePaise: 10000, salesOpen: true,
};
const season = [{ category: 'Gallery', pricePaise: 24000, salesOpen: true }] as const;

test('printed allocations reduce online capacity and a full allocation is sold out', () => {
  assert.deepEqual(dailyAvailability([gallery]).Gallery, {
    pricePaise: 10000, remaining: 8, status: 'Available',
  });
  assert.equal(dailyAvailability([{ ...gallery, printedReserved: 12 }]).Gallery.status, 'Sold Out');
  assert.equal(dailyAvailability([{ ...gallery, salesOpen: false }]).Gallery.status, 'Sales Closed');
  assert.equal(dailyAvailability([gallery]).VIP.status, 'Sales Closed');
});

test('season availability uses the tightest eligible day and requires configured allocations', () => {
  assert.equal(seasonAvailability(season, [[gallery], [{ ...gallery, printedReserved: 10 }]]).Gallery.remaining, 2);
  assert.equal(seasonAvailability(season, [[gallery], [{ ...gallery, printedReserved: 12 }]]).Gallery.status, 'Sold Out');
  assert.equal(seasonAvailability(season, [[gallery], []]).Gallery.status, 'Sales Closed');
  assert.equal(seasonAvailability(season, []).Gallery.status, 'Sales Closed');
});

test('active holds reduce the same capacity used by daily tickets and season passes', () => {
  const days = [[{ ...gallery, heldQuantity: '7' }], [{ ...gallery, heldQuantity: 8 }]];
  assert.equal(dailyAvailability(days[0]).Gallery.remaining, 1);
  assert.equal(seasonAvailability(season, days).Gallery.status, 'Sold Out');
});

test('holds expire in ten minutes or at the first covered day cutoff', () => {
  const days: AdmissionDay[] = [
    { date: '2027-01-02', gateClose: '21:00', status: 'PUBLISHED' },
    { date: '2027-01-03', gateClose: null, status: 'PUBLISHED' },
  ];
  assert.equal(holdExpiration(days, new Date('2027-01-02T15:00:00Z'), 'Asia/Kolkata').toISOString(), '2027-01-02T15:10:00.000Z');
  assert.equal(holdExpiration(days, new Date('2027-01-02T15:27:00Z'), 'Asia/Kolkata').toISOString(), '2027-01-02T15:30:00.000Z');
  assert.equal(holdExpiration(days.slice(1), new Date('2027-01-03T18:29:00Z'), 'Asia/Kolkata').toISOString(), '2027-01-03T18:30:00.000Z');
});
