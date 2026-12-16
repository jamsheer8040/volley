import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { allowAttempt } from '../src/attempt-limit.ts';
import { readBooking } from '../src/bookings.ts';
import { readCatalog } from '../src/catalog.ts';
import { createHold, type HoldRequest } from '../src/checkout-holds.ts';
import { database } from '../src/db.ts';
import { checkoutPolicy, type GuestCheckout } from '../src/guest-checkout.ts';

// Needs its own database. Every table in it is dropped on each run.
const url = process.env.TEST_DATABASE_URL;
const skip = url ? false : 'Set TEST_DATABASE_URL to run database tests.';
const dates = ['2099-01-02', '2099-01-03'];

const guest = (over: Partial<GuestCheckout> = {}): GuestCheckout => ({
  name: 'Test Guest', mobile: '+910000000000', email: 'guest@example.test',
  policyVersion: checkoutPolicy.version, expectedPricePaise: 50000, expectedDates: [dates[0]], ...over,
});
const daily = (quantity = 1, id: string = randomUUID()): HoldRequest => ({ id, type: 'daily', category: 'VIP', date: dates[0], quantity });

async function reserve(request: HoldRequest, details = guest()) {
  const result = await createHold(request, details);
  assert.ok('hold' in result && result.hold, JSON.stringify(result));
  return { status: result.status, ...result.hold };
}
const vipLeft = async () => (await readCatalog())!.days.map(({ availability }) => availability.VIP.remaining);
const expire = (id: string) => database().execute('UPDATE checkout_holds SET expires_at = UTC_TIMESTAMP(3) - INTERVAL 1 SECOND WHERE id = ?', [id]);
const pay = (id: string) => database().execute("UPDATE bookings SET status = 'PAID', paid_at = UTC_TIMESTAMP(3) WHERE hold_id = ?", [id]);

before(async () => {
  if (!url) return;
  const name = new URL(url).pathname.slice(1);
  if (!name.endsWith('_test')) throw new Error('TEST_DATABASE_URL must name a database ending in _test.');
  process.env.DATABASE_URL = url;
  process.env.APP_SECRET = 'test-only-secret-with-32-characters!';
  const connection = await database().getConnection();
  try {
    await connection.query('SET FOREIGN_KEY_CHECKS = 0');
    const [tables] = await connection.query<any[]>('SELECT table_name AS name FROM information_schema.tables WHERE table_schema = ?', [name]);
    for (const table of tables) await connection.query('DROP TABLE ??', [table.name]);
    await connection.query('SET FOREIGN_KEY_CHECKS = 1');
  } finally { connection.release(); }
  execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/migrate.mjs', import.meta.url))], { env: { ...process.env, DATABASE_URL: url } });
  const db = database();
  await db.query("INSERT INTO tournaments (id, name, venue, time_zone, start_date, end_date) VALUES (1, 'Test', 'Ground', 'Asia/Kolkata', ?, ?)", dates);
  for (const [index, date] of dates.entries()) {
    await db.query("INSERT INTO match_days (id, tournament_id, local_date, status) VALUES (?, 1, ?, 'PUBLISHED')", [index + 1, date]);
    await db.query("INSERT INTO match_day_inventory VALUES (?, 'VIP', 15, 5, 50000, TRUE)", [index + 1]);
  }
  await db.query("INSERT INTO season_products VALUES (1, 'VIP', 80000, TRUE)");
});
beforeEach(async () => {
  if (!url) return;
  await database().query('DELETE FROM bookings');
  await database().query('DELETE FROM checkout_holds');
});
after(async () => { if (url) await database().end(); });

test('a reservation creates one private booking and a retry returns the same one', { skip }, async () => {
  const request = daily(2);
  const first = await reserve(request);
  const retry = await reserve(request);
  assert.deepEqual([first.status, retry.status], [201, 200]);
  assert.match(first.reference, /^SV[2-9A-HJKMNP-Z]{8}$/);
  assert.deepEqual([retry.reference, retry.token], [first.reference, first.token]);
  const booking = await readBooking(first.token);
  assert.equal(booking?.status, 'PENDING_PAYMENT');
  assert.equal(booking?.amountPaise, 100000);
  assert.deepEqual(booking?.dates, [dates[0]]);
  assert.equal(await readBooking(first.reference), null);
  assert.equal(await readBooking('A'.repeat(43)), null);
  assert.equal((await createHold(request, guest({ email: 'other@example.test' }))).status, 409);
});

test('expired reservations free their places but paid bookings keep them', { skip }, async () => {
  const unpaid = await reserve(daily(4));
  const paid = await reserve(daily(3));
  assert.deepEqual(await vipLeft(), [3, 10]);
  await pay(paid.id);
  await expire(paid.id);
  await expire(unpaid.id);
  assert.deepEqual(await vipLeft(), [7, 10]);
  assert.equal((await readBooking(unpaid.token))?.status, 'EXPIRED');
  assert.equal((await readBooking(paid.token))?.status, 'PAID');
  assert.equal((await createHold(daily(8), guest())).status, 409);
  await reserve(daily(7));
});

test('a paid season pass takes a place on every match day', { skip }, async () => {
  const season = await reserve({ id: randomUUID(), type: 'season', category: 'VIP', date: null, quantity: 2 },
    guest({ expectedPricePaise: 80000, expectedDates: dates }));
  await pay(season.id);
  await expire(season.id);
  assert.deepEqual(await vipLeft(), [8, 8]);
});

test('simultaneous buyers cannot take more than the remaining places', { skip }, async () => {
  const paid = await reserve(daily(5));
  await pay(paid.id);
  await expire(paid.id);
  const results = await Promise.all(Array.from({ length: 20 }, () => createHold(daily(), guest())));
  assert.equal(results.filter(({ status }) => status === 201).length, 5);
  assert.equal(results.filter(({ status }) => status === 409).length, 15);
  const [[{ total }]] = await database().query<any[]>('SELECT COUNT(*) AS total FROM bookings');
  assert.equal(total, 6);
});

test('attempts are refused after the limit and other keys are unaffected', { skip }, async () => {
  const key = randomUUID();
  const results = [];
  for (let attempt = 0; attempt < 4; attempt++) results.push(await allowAttempt(key, 3));
  assert.deepEqual(results, [true, true, true, false]);
  assert.equal(await allowAttempt(randomUUID(), 3), true);
});
