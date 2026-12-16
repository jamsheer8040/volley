import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { after, before, beforeEach, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { POST as webhook } from '../app/api/payments/razorpay/webhook/route.ts';
import { allowAttempt } from '../src/attempt-limit.ts';
import { readBooking } from '../src/bookings.ts';
import { readCatalog } from '../src/catalog.ts';
import { createHold, type HoldRequest } from '../src/checkout-holds.ts';
import { database } from '../src/db.ts';
import { reconcileOrder, reconcilePending, startPayment } from '../src/payments.ts';
import { simulatePayment, testPaymentsEnabled } from '../src/test-payments.ts';
import { ticketPdf } from '../src/ticket-pdf.ts';
import { readTickets } from '../src/tickets.ts';
import { codeHash, qrHash, ticketCode, ticketQrToken } from '../src/ticket-keys.ts';
import { gateSummary, scanTicket, setManualCode, type ScanRequest } from '../src/gate.ts';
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

// Stands in for Razorpay's API, so no test reaches the network.
type FakePayment = { id: string; amount: number; currency: string; status: string; method: string; created_at: number };
const orders = new Map<string, { amount: number; payments: FakePayment[] }>();
let gatewayDown = false;
const fakeRazorpay: typeof fetch = async (input, init) => {
  const path = String(input).replace('https://api.razorpay.com/v1', '');
  if (gatewayDown) return Response.json({}, { status: 500 });
  if (path === '/orders') {
    const { amount, currency } = JSON.parse(String(init?.body));
    const id = 'order_' + randomUUID().slice(0, 14);
    orders.set(id, { amount, payments: [] });
    return Response.json({ id, amount, currency, status: 'created' });
  }
  const order = orders.get(path.split('/')[2]);
  return order ? Response.json({ items: order.payments }) : Response.json({}, { status: 400 });
};
async function openOrder(token: string) {
  const result = await startPayment(token);
  assert.ok('order' in result && result.order, JSON.stringify(result));
  return result.order.orderId;
}
function charge(orderId: string, over: Partial<FakePayment> = {}) {
  const order = orders.get(orderId)!;
  const payment = { id: 'pay_' + randomUUID().slice(0, 14), amount: order.amount, currency: 'INR', status: 'captured', method: 'upi', created_at: 1_800_000_000 + order.payments.length, ...over };
  order.payments.push(payment);
  return payment;
}
const ticketRows = async (id: string) => (await database().query<any[]>('SELECT * FROM tickets WHERE hold_id = ? ORDER BY sequence', [id]))[0];
const issues = async (id: string) => (await database().query<any[]>('SELECT issue FROM payments WHERE hold_id = ? ORDER BY provider_created_at', [id]))[0].map(({ issue }) => issue);
function notify(orderId: string, secret = 'fake-webhook') {
  const body = JSON.stringify({ event: 'payment.captured', payload: { payment: { entity: { order_id: orderId } } } });
  return webhook(new Request('http://localhost/api', { method: 'POST', body, headers: { 'x-razorpay-signature': createHmac('sha256', secret).update(body).digest('hex') } }));
}

before(async () => {
  if (!url) return;
  const name = new URL(url).pathname.slice(1);
  if (!name.endsWith('_test')) throw new Error('TEST_DATABASE_URL must name a database ending in _test.');
  process.env.DATABASE_URL = url;
  process.env.APP_SECRET = 'test-only-secret-with-32-characters!';
  Object.assign(process.env, { RAZORPAY_KEY_ID: 'rzp_test_fake', RAZORPAY_KEY_SECRET: 'fake', RAZORPAY_WEBHOOK_SECRET: 'fake-webhook' });
  globalThis.fetch = fakeRazorpay;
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
  await db.query("INSERT INTO staff (id, email, password_hash, role) VALUES (1, 'a@example.test', 'x', 'ADMIN'), (2, 'b@example.test', 'x', 'SCANNER')");
  await db.query("INSERT INTO season_products VALUES (1, 'VIP', 80000, TRUE)");
});
beforeEach(async () => {
  if (!url) return;
  for (const table of ['admissions', 'scan_attempts', 'audit_log', 'attempt_limits', 'tickets', 'payments', 'bookings']) await database().query('DELETE FROM ??', [table]);
  orders.clear();
  await database().query('UPDATE tournaments SET manual_code_enabled = FALSE');
  Object.assign(process.env, { TEST_PAYMENTS_ENABLED: 'true', APP_ORIGIN: 'http://localhost:3000' });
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

test('a verified payment issues exactly one set of tickets, even with simultaneous notifications', { skip }, async () => {
  const hold = await reserve(daily(3));
  const [first, second] = await Promise.all([openOrder(hold.token), openOrder(hold.token)]);
  assert.equal(first, second);
  await reconcileOrder(first);
  assert.equal((await ticketRows(hold.id)).length, 0);
  charge(first);
  const replies = await Promise.all(Array.from({ length: 8 }, () => notify(first)));
  assert.ok(replies.every(({ status }) => status === 200));
  const tickets = await ticketRows(hold.id);
  assert.deepEqual(tickets.map(({ sequence }) => sequence), [1, 2, 3]);
  for (const ticket of tickets) {
    const code = ticketCode(ticket.id, ticket.code_attempt);
    assert.match(code, /^[2-9A-HJKMNP-Z]{6}$/);
    assert.deepEqual(codeHash(code.toLowerCase()), ticket.code_hash);
    assert.deepEqual(qrHash(ticketQrToken(ticket.id)), ticket.qr_hash);
  }
  assert.equal((await readBooking(hold.token))?.status, 'PAID');
  assert.deepEqual(await issues(hold.id), [null]);
  assert.equal((await startPayment(hold.token)).status, 409);
});

test('forged notifications, failed payments and uncaptured payments issue nothing', { skip }, async () => {
  const hold = await reserve(daily());
  const orderId = await openOrder(hold.token);
  charge(orderId, { status: 'failed' });
  const waiting = charge(orderId, { status: 'authorized' });
  assert.equal((await notify(orderId, 'wrong-secret')).status, 401);
  assert.equal((await notify(orderId)).status, 200);
  assert.equal((await readBooking(hold.token))?.status, 'PENDING_PAYMENT');
  assert.equal((await ticketRows(hold.id)).length, 0);
  waiting.status = 'captured';
  await notify(orderId);
  assert.equal((await ticketRows(hold.id)).length, 1);
  assert.equal((await notify('order_from_elsewhere')).status, 200);
});

test('a wrong amount or currency is flagged and issues nothing', { skip }, async () => {
  for (const over of [{ amount: 100 }, { currency: 'USD' }]) {
    const hold = await reserve(daily());
    const orderId = await openOrder(hold.token);
    charge(orderId, over);
    await reconcileOrder(orderId);
    assert.equal((await readBooking(hold.token))?.status, 'PAYMENT_EXCEPTION');
    assert.deepEqual(await issues(hold.id), ['AMOUNT_MISMATCH']);
    assert.equal((await ticketRows(hold.id)).length, 0);
  }
});

test('a second charge keeps the booking paid and is flagged', { skip }, async () => {
  const hold = await reserve(daily(2));
  const orderId = await openOrder(hold.token);
  charge(orderId);
  await reconcileOrder(orderId);
  charge(orderId);
  await reconcileOrder(orderId);
  await reconcileOrder(orderId);
  assert.equal((await readBooking(hold.token))?.status, 'PAID');
  assert.deepEqual(await issues(hold.id), [null, 'EXTRA_CHARGE']);
  assert.equal((await ticketRows(hold.id)).length, 2);
});

test('a late payment gets tickets only while places and dates are still available', { skip }, async () => {
  const free = await reserve(daily(4));
  const freeOrder = await openOrder(free.token);
  await expire(free.id);
  assert.equal((await startPayment(free.token)).status, 409);
  charge(freeOrder);
  await reconcileOrder(freeOrder);
  assert.equal((await ticketRows(free.id)).length, 4);

  const late = await reserve(daily(6));
  const lateOrder = await openOrder(late.token);
  await expire(late.id);
  await reserve(daily(1));
  charge(lateOrder);
  await reconcileOrder(lateOrder);
  const sold = await readBooking(late.token);
  assert.deepEqual([sold?.status, sold?.issue], ['PAYMENT_EXCEPTION', 'SOLD_OUT']);
  assert.equal((await ticketRows(late.id)).length, 0);

  const cancelled = await reserve(daily(1));
  const cancelledOrder = await openOrder(cancelled.token);
  await expire(cancelled.id);
  charge(cancelledOrder);
  await database().query("UPDATE match_days SET status = 'CANCELLED' WHERE id = 1");
  try { await reconcileOrder(cancelledOrder); }
  finally { await database().query("UPDATE match_days SET status = 'PUBLISHED' WHERE id = 1"); }
  assert.equal((await readBooking(cancelled.token))?.issue, 'DATE_PASSED');
});

test('an outage asks Razorpay to resend, and the scheduled check finds missed payments', { skip }, async () => {
  const hold = await reserve(daily());
  const orderId = await openOrder(hold.token);
  charge(orderId);
  gatewayDown = true;
  try { assert.equal((await notify(orderId)).status, 500); } finally { gatewayDown = false; }
  assert.equal((await ticketRows(hold.id)).length, 0);
  assert.deepEqual(await reconcilePending(), { checked: 1, failed: 0 });
  assert.equal((await ticketRows(hold.id)).length, 1);
});

test('simulated payments work only on localhost and never with live keys', () => {
  const saved = { ...process.env };
  try {
    const enabled = (flag: string, origin: string, key = '') => {
      Object.assign(process.env, { TEST_PAYMENTS_ENABLED: flag, APP_ORIGIN: origin, RAZORPAY_KEY_ID: key });
      return testPaymentsEnabled();
    };
    assert.equal(enabled('true', 'http://localhost:3000'), true);
    assert.equal(enabled('false', 'http://localhost:3000'), false);
    assert.equal(enabled('true', 'https://tickets.example.com'), false);
    assert.equal(enabled('true', 'https://localhost.example.com'), false);
    assert.equal(enabled('true', 'http://localhost:3000', 'rzp_live_x'), false);
    assert.equal(enabled('true', ''), false);
  } finally { Object.assign(process.env, saved); }
});

test('a simulated payment issues one set of downloadable test tickets', { skip }, async () => {
  Object.assign(process.env, { TEST_PAYMENTS_ENABLED: 'true', APP_ORIGIN: 'http://localhost:3000' });
  const hold = await reserve(daily(2), guest({ name: 'അനു Test' }));
  assert.equal(await readTickets(hold.token), null);
  await Promise.all([simulatePayment(hold.token), simulatePayment(hold.token)]);
  const set = await readTickets(hold.token);
  assert.equal(set?.test, true);
  assert.deepEqual(set?.tickets.map(({ number }) => number), [hold.reference + '-01', hold.reference + '-02']);
  assert.equal(new Set(set?.tickets.map(({ qr }) => qr)).size, 2);
  assert.equal(Buffer.from(await ticketPdf(set!)).subarray(0, 5).toString(), '%PDF-');
  await database().query("UPDATE tickets SET status = 'BLOCKED' WHERE hold_id = ? AND sequence = 1", [hold.id]);
  assert.deepEqual((await readTickets(hold.token))?.tickets.map(({ number }) => number), [hold.reference + '-02']);
  assert.equal(await simulatePayment('A'.repeat(43)), false);
});

async function issue(request: HoldRequest, details = guest()) {
  const hold = await reserve(request, details);
  await simulatePayment(hold.token);
  return (await readTickets(hold.token))!.tickets;
}
const season = (): [HoldRequest, GuestCheckout] => [{ id: randomUUID(), type: 'season', category: 'VIP', date: null, quantity: 1 }, guest({ expectedPricePaise: 80000, expectedDates: dates })];
const scan = (value: string, over: Partial<ScanRequest> = {}) =>
  scanTicket({ staffId: 2, method: 'QR', value, requestId: randomUUID(), testDate: dates[0], ...over });
const admissions = async () => (await database().query<any[]>('SELECT * FROM admissions'))[0];

test('a daily ticket gets one entry, on its own date only', { skip }, async () => {
  const [ticket, unused] = await issue(daily(2));
  const early = await scan(ticket.qr, { testDate: '2099-01-01' });
  assert.deepEqual([early.result, early.nextDate], ['WRONG_DAY', dates[0]]);
  const first = await scan(ticket.qr);
  assert.deepEqual([first.result, first.category, first.number], ['ALLOWED', 'VIP', ticket.number]);
  const second = await scan(ticket.qr);
  assert.equal(second.result, 'ALREADY_USED');
  assert.ok(second.admittedAt);
  assert.equal((await scan(ticket.qr, { testDate: dates[1] })).result, 'ALREADY_USED');
  assert.equal((await scan(unused.qr, { testDate: dates[1] })).result, 'EXPIRED');
  assert.equal((await admissions()).length, 1);
});

test('a season pass gets one entry on each match day', { skip }, async () => {
  const [pass] = await issue(...season());
  const results = [];
  for (const testDate of [dates[0], dates[0], dates[1], dates[1], '2099-01-04']) results.push((await scan(pass.qr, { testDate })).result);
  assert.deepEqual(results, ['ALLOWED', 'ALREADY_USED', 'ALLOWED', 'ALREADY_USED', 'EXPIRED']);
});

test('phones scanning the same ticket together admit one person', { skip }, async () => {
  await setManualCode(1, true);
  const [ticket] = await issue(daily());
  const results = await Promise.all(Array.from({ length: 8 }, (_, index) => index % 2
    ? scan(ticket.code, { method: 'CODE', staffId: 1 }) : scan(ticket.qr)));
  assert.equal(results.filter(({ result }) => result === 'ALLOWED').length, 1);
  assert.equal(results.filter(({ result }) => result === 'ALREADY_USED').length, 7);
  assert.equal((await admissions()).length, 1);
});

test('repeating a request after a lost reply keeps the same approval', { skip }, async () => {
  const [ticket] = await issue(daily());
  const requestId = randomUUID();
  const results = await Promise.all([scan(ticket.qr, { requestId }), scan(ticket.qr, { requestId })]);
  assert.deepEqual(results.map(({ result }) => result), ['ALLOWED', 'ALLOWED']);
  assert.equal((await scan(ticket.qr)).result, 'ALREADY_USED');
  assert.equal((await admissions()).length, 1);
});

test('manual codes work only while switched on, and wrong codes are limited', { skip }, async () => {
  const [ticket] = await issue(daily());
  const code = (value: string) => scan(value, { method: 'CODE' });
  assert.equal((await code(ticket.code)).result, 'MANUAL_DISABLED');
  await setManualCode(1, true);
  await setManualCode(1, true);
  const [[{ changes }]] = await database().query<any[]>('SELECT COUNT(*) AS changes FROM audit_log');
  assert.equal(changes, 1);
  for (let attempt = 0; attempt < 20; attempt++) assert.equal((await code('222222')).result, 'INVALID');
  assert.equal((await code(ticket.code)).result, 'TOO_MANY_CODES');
  assert.equal((await scan(ticket.code.toLowerCase(), { method: 'CODE', staffId: 1 })).result, 'ALLOWED');
  assert.equal((await scan(ticket.qr)).result, 'ALREADY_USED');
});

test('blocked, unknown, cancelled-day and test tickets are refused', { skip }, async () => {
  const [ticket, blocked] = await issue(daily(2));
  await database().query("UPDATE tickets SET status = 'BLOCKED' WHERE sequence = 2");
  assert.equal((await scan(blocked.qr)).result, 'BLOCKED');
  assert.equal((await scan('https://example.com/not-a-ticket')).result, 'INVALID');
  await database().query("UPDATE match_days SET status = 'CANCELLED' WHERE id = 1");
  try { assert.equal((await scan(ticket.qr)).result, 'WRONG_DAY'); }
  finally { await database().query("UPDATE match_days SET status = 'PUBLISHED' WHERE id = 1"); }
  process.env.APP_ORIGIN = 'https://tickets.example.com';
  assert.equal((await scan(ticket.qr)).result, 'INVALID');
  // A live site ignores a pretend date, even for a real ticket.
  await database().query("UPDATE payments SET method = 'upi'");
  assert.equal((await scan(ticket.qr)).result, 'WRONG_DAY');
  assert.equal((await admissions()).length, 0);
  assert.equal((await gateSummary(2))?.recent.length, 5);
  assert.ok(!JSON.stringify(await database().query('SELECT * FROM scan_attempts')).includes(ticket.qr));
});
