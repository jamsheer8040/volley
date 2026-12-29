import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { after, before, beforeEach, mock, test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { POST as webhook } from '../app/api/payments/razorpay/webhook/route.ts';
import { allowAttempt } from '../src/attempt-limit.ts';
import { readBooking } from '../src/bookings.ts';
import { readCatalog } from '../src/catalog.ts';
import { createHold, type HoldRequest } from '../src/checkout-holds.ts';
import { cancelDay, dayCustomers, markTold, moveDay } from '../src/day-changes.ts';
import { database } from '../src/db.ts';
import { reconcileOrder, reconcilePending, startPayment } from '../src/payments.ts';
import { simulatePayment, testPaymentsEnabled } from '../src/test-payments.ts';
import { POST as holdRoute } from '../app/api/checkout/holds/route.ts';
import { disableTestEvent, startTestEvent } from '../src/events.ts';
import { POST as eventsRoute } from '../app/api/admin/events/route.ts';
import { PUT as inventoryRoute } from '../app/api/admin/inventory/route.ts';
import { GET as daysRoute } from '../app/api/admin/match-days/route.ts';
import { ticketPdf } from '../src/ticket-pdf.ts';
import { readTickets } from '../src/tickets.ts';
import { listPrintable, printTickets, type PrintChoice } from '../src/ticket-print.ts';
import { GET as printRoute } from '../app/api/admin/print/route.ts';
import { PDFDocument } from 'pdf-lib';
import { codeHash, qrHash, ticketCode, ticketQrToken } from '../src/ticket-keys.ts';
import { gateList, gateListCsv, savePaperEntries } from '../src/gate-list.ts';
import { GET as gateListRoute, POST as paperRoute } from '../app/api/admin/gate-list/route.ts';
import { gateSummary, scanTicket, setManualCode, type ScanRequest } from '../src/gate.ts';
import { csvCell, exportBookings, findBookings, readOfficeBooking, resolvePayment, setTicketBlocked, ticketLink } from '../src/office.ts';
import { createStaff, listStaff, updateStaff } from '../src/staff-accounts.ts';
import { createSession, getStaff } from '../src/staff.ts';
import { verifyPassword } from '../src/password.ts';
import { GET as exportRoute } from '../app/api/admin/bookings/export/route.ts';
import { POST as searchRoute } from '../app/api/admin/bookings/route.ts';
import { GET as bookingRoute, POST as bookingAction } from '../app/api/admin/bookings/[reference]/route.ts';
import { GET as staffRoute, PATCH as staffChange, POST as staffCreate } from '../app/api/admin/staff/route.ts';
import { checkoutPolicy, type GuestCheckout } from '../src/guest-checkout.ts';
import { GET as settingsRoute, PUT as settingsChange } from '../app/api/admin/payment-settings/route.ts';
import { GET as salesRoute, POST as sellRoute } from '../app/api/admin/sales/route.ts';
import { POST as gateRoute } from '../app/api/gate/route.ts';
import { GET as changeList, POST as changeDay } from '../app/api/admin/match-days/change/route.ts';
import { cancelSale, issueOrder, parseManualPayment, releaseOrder, salesByStaff, sellTickets, type ManualPayment } from '../src/manual-sales.ts';
import { parsePaymentSettings, readPaymentSettings, savePaymentSettings } from '../src/payment-settings.ts';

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
  await database().query("UPDATE tournaments SET manual_code_enabled = FALSE, order_mode = 'ONLINE', next_serial = serial_start");
  Object.assign(process.env, { TEST_PAYMENTS_ENABLED: 'true', APP_ORIGIN: 'http://localhost:3000' });
  await database().query('DELETE FROM checkout_holds');
  await database().query('DELETE FROM staff WHERE id > 2');
  await database().query('DELETE FROM staff_sessions');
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
// The gate uses the server's clock, so the tests move that clock to the match day while they scan.
let clocks = 0;
async function onClock<T>(date: string, work: () => Promise<T>) {
  if (!clocks++) mock.timers.enable({ apis: ['Date'], now: Date.parse(date + 'T06:00:00Z') });
  try { return await work(); } finally { if (!--clocks) mock.timers.reset(); }
}
const scan = (value: string, { date = dates[0], ...over }: Partial<ScanRequest> & { date?: string } = {}) =>
  onClock(date, () => scanTicket({ staffId: 2, method: 'QR', value, requestId: randomUUID(), ...over }));
const admissions = async () => (await database().query<any[]>('SELECT * FROM admissions'))[0];

test('a daily ticket gets one entry, on its own date only', { skip }, async () => {
  const [ticket, unused] = await issue(daily(2));
  const early = await scan(ticket.qr, { date: '2099-01-01' });
  assert.deepEqual([early.result, early.nextDate], ['WRONG_DAY', dates[0]]);
  const first = await scan(ticket.qr);
  assert.deepEqual([first.result, first.category, first.number], ['ALLOWED', 'VIP', ticket.number]);
  assert.deepEqual([first.name, first.mobile], ['Test Guest', '+910000000000']);
  assert.equal((await scan('unknown-ticket')).name, undefined);
  assert.ok(!JSON.stringify(await gateSummary(2)).includes('Test Guest'));
  const second = await scan(ticket.qr);
  assert.equal(second.result, 'ALREADY_USED');
  assert.ok(second.admittedAt);
  assert.equal((await scan(ticket.qr, { date: dates[1] })).result, 'ALREADY_USED');
  assert.equal((await scan(unused.qr, { date: dates[1] })).result, 'EXPIRED');
  assert.equal((await admissions()).length, 1);
});

test('a ticket scanned at the wrong gate is not used and still works at its own gate', { skip }, async () => {
  const [ticket] = await issue(daily());
  const wrong = await scan(ticket.qr, { gate: ['Chair', 'Gallery'] });
  assert.deepEqual([wrong.result, wrong.category], ['WRONG_GATE', 'VIP']);
  assert.equal((await admissions()).length, 0);
  assert.equal((await scan(ticket.qr, { gate: ['Chair'], date: '2099-01-01' })).result, 'WRONG_DAY');
  assert.equal((await scan(ticket.qr, { gate: ['VIP'] })).result, 'ALLOWED');
  assert.equal((await scan(ticket.qr, { gate: ['Chair'] })).result, 'ALREADY_USED');
  const [pass] = await issue(...season());
  assert.equal((await scan(pass.qr, { gate: ['Chair'] })).result, 'WRONG_GATE');
  assert.equal((await scan(pass.qr, { gate: ['VIP'] })).result, 'ALLOWED');
  for (const gate of [[], ['Balcony'], 'VIP']) {
    assert.equal((await gateRoute(await asStaff(2, { method: 'QR', value: ticket.qr, requestId: randomUUID(), gate }))).status, 400);
  }
});

test('a gate set on the scanner account wins over the phone', { skip }, async () => {
  const [ticket] = await issue(daily());
  assert.equal((await createStaff(1, 'chair@example.test', 'ISSUER', ['Chair'])).status, 400);
  assert.equal((await createStaff(1, 'chair@example.test', 'SCANNER', ['Balcony'])).status, 400);
  assert.equal((await createStaff(1, 'chair@example.test', 'SCANNER', ['VIP', 'Chair', 'Chair'])).status, 201);
  const account = async () => (await listStaff()).find(({ email }) => email === 'chair@example.test')!;
  const { id, gate } = await account();
  assert.deepEqual(gate, ['Chair', 'VIP']);
  const post = async (over = {}) => (await onClock(dates[0], async () =>
    (await gateRoute(await asStaff(id, { method: 'QR', value: ticket.qr, requestId: randomUUID(), ...over }))).json())).result;
  assert.equal((await staffChange(await asStaff(1, { id, change: 'gate', gate: ['Chair'] }))).status, 200);
  assert.deepEqual((await getStaff(await asStaff(id)))?.gate, ['Chair']);
  assert.equal(await post({ gate: ['VIP'] }), 'WRONG_GATE');
  assert.equal(await post(), 'WRONG_GATE');
  assert.equal((await updateStaff(1, id, 'gate', 'VIP')).status, 400);
  assert.equal((await updateStaff(1, 1, 'gate', ['VIP'])).status, 403);
  assert.equal((await updateStaff(1, id, 'gate', [])).status, 200);
  assert.equal((await account()).gate, null);
  assert.equal(await post({ gate: ['Chair'] }), 'WRONG_GATE');
  assert.equal(await post({ gate: ['VIP'] }), 'ALLOWED');
});

test('tickets get serial numbers in order from 8041, also when sold at the same moment', { skip }, async () => {
  const first = await issue(daily(3));
  assert.deepEqual(first.map(({ serial }) => serial), [8041, 8042, 8043]);
  const both = await Promise.all([issue(daily(2)), issue(daily(2), guest({ mobile: '+919876500009' })), issue(daily())]);
  assert.deepEqual(both.flat().map(({ serial }) => serial).sort(), [8044, 8045, 8046, 8047, 8048]);
  for (const tickets of both) if (tickets[1]) assert.equal(tickets[1].serial, tickets[0].serial + 1);
  assert.equal((await scan(first[1].qr)).serial, 8042);
  const found = (await findBookings('8042', 'all')).bookings;
  assert.deepEqual([found.length, (await readOfficeBooking(found[0].reference))!.tickets.map(({ serial }) => serial)], [1, [8041, 8042, 8043]]);
});

test('the gate list shows who may enter, and paper entries use up the tickets', { skip }, async () => {
  const [used, paper, blocked] = await issue(daily(3), guest({ name: '=Cmd', mobile: '+919876501234' }));
  const [pass] = await issue(...season());
  const [later] = await issue({ ...daily(), type: 'daily', date: dates[1] }, guest({ expectedDates: [dates[1]] }));
  await database().query("UPDATE tickets SET status = 'BLOCKED' WHERE serial = ?", [blocked.serial]);
  await scan(used.qr);
  const { rows } = await gateList(1, dates[0]);
  assert.deepEqual(rows.map(({ serial, mobile, type, enteredAt }) => [serial, mobile, type, Boolean(enteredAt)]),
    [[used.serial, '1234', 'daily', true], [paper.serial, '1234', 'daily', false], [pass.serial, '0000', 'season', false]]);
  assert.ok(gateListCsv({ rows }).includes('"\'=Cmd"'));
  assert.deepEqual((await gateList(1, dates[1])).rows.map(({ serial }) => serial), [pass.serial, later.serial]);

  const save = (date: string, ...serials: number[]) => onClock(dates[0], () => savePaperEntries(1, date, serials));
  assert.deepEqual(await save(dates[0], pass.serial, paper.serial, paper.serial, used.serial, blocked.serial, later.serial, 9999), {
    saved: [paper.serial, pass.serial], already: [used.serial],
    refused: [{ serial: blocked.serial, reason: 'Blocked or cancelled ticket' }, { serial: later.serial, reason: 'Not a ticket for this day' }, { serial: 9999, reason: 'No ticket has this number' }],
  });
  assert.ok('error' in await save(dates[1], later.serial));
  assert.equal((await scan(paper.qr)).result, 'ALREADY_USED');
  assert.equal((await scan(pass.qr)).result, 'ALREADY_USED');
  assert.equal((await scan(pass.qr, { date: dates[1] })).result, 'ALLOWED');

  // A scan and a paper entry at the same moment count once.
  const [both] = await issue(daily());
  const [scanned, saved] = await Promise.all([scan(both.qr), save(dates[0], both.serial)]);
  assert.equal(Number(scanned.result === 'ALLOWED') + ('saved' in saved ? saved.saved.length : 0), 1);

  const get = async (id: number, query = '') => gateListRoute(new Request('http://localhost:3000/api' + query, { headers: { cookie: 'courtside_staff=' + await createSession(id) } }));
  assert.deepEqual([(await get(2)).status, (await get(1, '?date=x')).status, (await (await get(1)).json()).dates], [403, 400, dates]);
  assert.equal((await paperRoute(await asStaff(2, { date: dates[0], serials: [1] }))).status, 403);
  for (const serials of [[], ['8041'], [1.5], Array(501).fill(1)]) assert.equal((await paperRoute(await asStaff(1, { date: dates[0], serials }))).status, 400);
});

test('tickets print in number order with 1, 2 or 4 on an A4 page', { skip }, async () => {
  const [, , blocked] = await issue(daily(3));
  const [pass] = await issue(...season());
  const later = await issue({ ...daily(3), type: 'daily', date: dates[1] }, guest({ expectedDates: [dates[1]] }));
  await database().query("UPDATE tickets SET status = 'BLOCKED' WHERE serial = ?", [blocked.serial]);
  const print = async (over: Partial<PrintChoice> = {}) => {
    const result = await printTickets(1, { perPage: 1, date: null, category: null, from: null, to: null, serials: null, ...over });
    if ('error' in result) return result.error;
    const pages = (await PDFDocument.load(result.pdf!)).getPages();
    return [result.count, result.first, result.last, pages.length, pages[0].getWidth() > pages[0].getHeight()];
  };
  assert.deepEqual(await print(), [6, 8041, 8047, 6, false]);
  assert.deepEqual(await print({ perPage: 2 }), [6, 8041, 8047, 3, true]);
  assert.deepEqual(await print({ perPage: 4 }), [6, 8041, 8047, 2, false]);
  assert.deepEqual(await print({ date: dates[1], perPage: 4 }), [4, pass.serial, later[2].serial, 1, false]);
  assert.deepEqual(await print({ from: 8042, to: 8045 }), [3, 8042, 8045, 3, false]);
  assert.equal(await print({ category: 'Chair' }), 'No tickets match this choice.');

  // Tickets picked one by one, from any day, still come out in number order.
  const chosen = [later[2].serial, 8041, blocked.serial, 9999];
  assert.deepEqual(await print({ serials: chosen, date: dates[0], perPage: 2 }), [2, 8041, later[2].serial, 1, true]);
  assert.equal(await print({ serials: [blocked.serial] }), 'These numbers have no valid ticket.');
  assert.deepEqual((await listPrintable({ date: dates[1], category: 'VIP' })).map(({ serial, mobile }) => [serial, mobile]), [pass, ...later].map(({ serial }) => [serial, '0000']));

  const get = async (id: number, query: string) => printRoute(new Request('http://localhost:3000/api?' + query, { headers: { cookie: 'courtside_staff=' + await createSession(id) } }));
  assert.equal((await get(2, 'perPage=4')).status, 403);
  for (const bad of ['perPage=3', 'perPage=4&date=x', 'perPage=4&category=Sofa', 'perPage=4&from=80a', 'perPage=4&from=9&to=8', 'perPage=4&serials=', 'perPage=4&serials=8041,x', 'list&date=x']) assert.equal((await get(1, bad)).status, 400, bad);
  const good = await get(1, 'perPage=4&date=&category=&from=&to=');
  assert.deepEqual([good.status, good.headers.get('cache-control'), JSON.parse(good.headers.get('x-tickets')!).count], [200, 'private, no-store', 6]);
  assert.equal(JSON.parse((await get(1, 'perPage=4&serials=8041,8043,9001-9003')).headers.get('x-tickets')!).missing, '8043, 9001-9003');
  assert.equal((await (await get(1, 'list&date=&category=')).json()).tickets.length, 6);
});

test('a season pass gets one entry on each match day', { skip }, async () => {
  const [pass] = await issue(...season());
  const results = [];
  for (const date of [dates[0], dates[0], dates[1], dates[1], '2099-01-04']) results.push((await scan(pass.qr, { date })).result);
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
  process.env.APP_ORIGIN = 'http://localhost:3000';
  // A date sent by the phone is ignored. The server's own date decides.
  const reply = await gateRoute(await asStaff(2, { method: 'QR', value: ticket.qr, requestId: randomUUID(), testDate: dates[0] }));
  assert.equal((await reply.json()).result, 'WRONG_DAY');
  assert.equal((await admissions()).length, 0);
  assert.equal((await gateSummary(2))?.recent.length, 5);
  assert.ok(!JSON.stringify(await database().query('SELECT * FROM scan_attempts')).includes(ticket.qr));
});

const history = async () => (await database().query<any[]>('SELECT action, details, staff_id FROM audit_log ORDER BY id'))[0];
const asStaff = async (staffId: number, body?: object, origin = 'http://localhost:3000') => new Request('http://localhost:3000/api', {
  method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { cookie: 'courtside_staff=' + await createSession(staffId), origin },
});

test('office search finds a booking by reference, ticket number, name, email and mobile', { skip }, async () => {
  const hold = await reserve(daily(2), guest({ name: 'അനു 50%_Nair', email: 'anu@example.test', mobile: '+919876501234' }));
  await reserve(daily(1), guest({ name: 'Other Person' }));
  await simulatePayment(hold.token);
  const found = async (search: string) => (await findBookings(search, 'all')).bookings.map(({ reference }) => reference);
  for (const search of [hold.reference, hold.reference.toLowerCase(), hold.reference + '-02', 'അനു', '50%_n', 'ANU@example', '98765 01234', '+91 98765-01234', '09876501234']) {
    assert.deepEqual(await found(search), [hold.reference], search);
  }
  assert.equal((await found('')).length, 2);
  for (const search of ['%', '_']) assert.deepEqual(await found(search), [hold.reference], search);
  assert.deepEqual(await found("' OR 1=1 --"), []);
  assert.equal(await readOfficeBooking('SV22222222'), null);
});

test('blocking needs a reason, stops entry, keeps history and can be undone', { skip }, async () => {
  const hold = await reserve(...season());
  await simulatePayment(hold.token);
  const [pass] = (await readTickets(hold.token))!.tickets;
  assert.equal((await scan(pass.qr)).result, 'ALLOWED');
  const act = async (body: object) => (await bookingAction(await asStaff(1, body), { params: Promise.resolve({ reference: hold.reference }) })).status;
  assert.equal(await act({ action: 'block', ticket: 1, reason: '  ' }), 400);
  assert.equal(await act({ action: 'block', ticket: 2, reason: 'Wrong ticket' }), 404);
  const places = await vipLeft();
  assert.equal(await act({ action: 'block', ticket: 1, reason: 'Reported stolen' }), 200);
  assert.equal(await act({ action: 'block', ticket: 1, reason: 'Pressed twice' }), 200);
  assert.equal((await scan(pass.qr, { date: dates[1] })).result, 'BLOCKED');
  assert.equal(await readTickets(hold.token), null);
  assert.equal((await ticketLink(1, hold.reference)).status, 409);
  const booking = (await readOfficeBooking(hold.reference))!;
  assert.deepEqual([booking.status, booking.tickets[0].status, booking.tickets[0].entries.length, booking.payments[0].status], ['PAID', 'BLOCKED', 1, 'captured']);
  assert.deepEqual(booking.history.map(({ action, reason, ticket }) => [action, reason, ticket]), [['ticket_blocked', 'Reported stolen', 1]]);
  assert.deepEqual(await vipLeft(), places);
  assert.equal(await act({ action: 'unblock', ticket: 1, reason: 'Found again' }), 200);
  assert.equal((await scan(pass.qr, { date: dates[1] })).result, 'ALLOWED');
});

test('resending gives the same private link, only for valid tickets, and never logs it', { skip }, async () => {
  const hold = await reserve(daily());
  assert.equal((await ticketLink(1, hold.reference)).status, 409);
  await simulatePayment(hold.token);
  const sent = await ticketLink(1, hold.reference);
  assert.equal(sent.link, 'http://localhost:3000/booking/' + hold.token);
  assert.deepEqual(sent.preview?.tickets, (await readTickets(hold.token))!.tickets);
  const log = await history();
  assert.deepEqual(log.map(({ action }) => action), ['ticket_link_opened']);
  assert.ok(!JSON.stringify(log).includes(hold.token));
});

test('payment problems stay listed until the office settles them with a note', { skip }, async () => {
  const hold = await reserve(daily());
  const orderId = await openOrder(hold.token);
  const wrong = charge(orderId, { amount: 100 });
  await reconcileOrder(orderId);
  const listed = async () => (await findBookings('', 'problems')).bookings.map(({ reference }) => reference);
  assert.deepEqual(await listed(), [hold.reference]);
  const other = await reserve(daily());
  assert.equal((await resolvePayment(1, other.reference, wrong.id, 'Wrong booking')).status, 404);
  assert.equal((await resolvePayment(1, hold.reference, wrong.id, 'Refunded in Razorpay')).status, 200);
  assert.equal((await resolvePayment(1, hold.reference, wrong.id, 'Again')).status, 409);
  await reconcileOrder(orderId);
  assert.deepEqual(await listed(), []);
  assert.equal((await findBookings('', 'all')).problems, 0);
  const [payment] = (await readOfficeBooking(hold.reference))!.payments;
  assert.equal(Date.parse(payment.at), 1_800_000_000_000);
  assert.deepEqual([payment.issue, payment.note, payment.resolvedBy], ['AMOUNT_MISMATCH', 'Refunded in Razorpay', 'a@example.test']);
});

test('the export holds paid bookings only and cannot run formulas', { skip }, async () => {
  const hold = await reserve(daily(2), guest({ name: '=HYPERLINK("x")', mobile: '+919876501234' }));
  const unpaid = await reserve(daily());
  await simulatePayment(hold.token);
  const csv = await exportBookings(1);
  assert.equal(csv.charCodeAt(0), 0xFEFF);
  assert.ok(csv.includes(hold.reference) && !csv.includes(unpaid.reference));
  assert.ok(csv.includes('"\'=HYPERLINK(""x"")"') && csv.includes('"\'+919876501234"') && csv.includes('"1000.00"'));
  assert.ok(!csv.includes(hold.token));
  assert.equal(csv.trim().split('\r\n').length, 2);
  assert.deepEqual(['a,"b"', ' @x', null, 5].map(csvCell), ['"a,""b"""', '"\' @x"', '""', '"5"']);
});

test('scanner accounts are created with a one-time password and lose access at once when changed', { skip }, async () => {
  const created = await createStaff(1, ' Gate1@Example.test ', 'SCANNER');
  assert.deepEqual([created.status, created.email], [201, 'gate1@example.test']);
  assert.match(created.password!, /^([2-9A-HJKMNP-Z]{4}-){3}[2-9A-HJKMNP-Z]{4}$/);
  assert.equal((await createStaff(1, 'gate1@example.test', 'SCANNER')).status, 409);
  assert.equal((await createStaff(1, 'not an email', 'SCANNER')).status, 400);
  const { id } = (await listStaff()).find(({ email }) => email === 'gate1@example.test')!;
  const stored = async () => (await database().query<any[]>('SELECT password_hash AS hash FROM staff WHERE id = ?', [id]))[0][0].hash;
  assert.equal(await verifyPassword(created.password!, await stored()), true);

  const phone = await asStaff(id);
  assert.equal((await getStaff(phone))?.role, 'SCANNER');
  const changed = await updateStaff(1, id, 'password');
  assert.equal(await getStaff(phone), undefined);
  assert.equal(await verifyPassword(created.password!, await stored()), false);
  assert.equal(await verifyPassword(changed.password!, await stored()), true);
  const next = await asStaff(id);
  await updateStaff(1, id, 'off');
  assert.equal(await getStaff(next), undefined);
  await updateStaff(1, id, 'on');
  assert.equal(await getStaff(next), undefined);
  assert.equal((await updateStaff(1, 1, 'off')).status, 403);
  assert.equal((await updateStaff(1, 999999, 'off')).status, 404);
  const log = JSON.stringify(await history());
  assert.ok(!log.includes(created.password!) && !log.includes(changed.password!));
});

test('scanner accounts, signed-out visitors and other sites cannot use the office tools', { skip }, async () => {
  const hold = await reserve(daily());
  await simulatePayment(hold.token);
  const params = { params: Promise.resolve({ reference: hold.reference }) };
  const signedOut = (body?: object) => new Request('http://localhost:3000/api', { method: body ? 'POST' : 'GET', body: body && JSON.stringify(body), headers: { origin: 'http://localhost:3000' } });
  const block = { action: 'block', ticket: 1, reason: 'Not allowed' };
  const calls: [(request: Request) => Promise<Response>, object?][] = [
    [searchRoute, { search: '' }], [exportRoute], [staffRoute], [staffCreate, { email: 'x@example.test' }], [staffChange, { id: 2, change: 'off' }],
    [(request) => bookingRoute(request, params)], [(request) => bookingAction(request, params), block],
  ];
  for (const [call, body] of calls) {
    assert.equal((await call(signedOut(body))).status, 401);
    assert.equal((await call(await asStaff(2, body))).status, 403);
    if (body) assert.equal((await call(await asStaff(1, body, 'https://evil.example'))).status, 403);
  }
  assert.equal((await listStaff()).length, 2);
  assert.equal((await readOfficeBooking(hold.reference))!.tickets[0].status, 'VALID');
  assert.equal((await searchRoute(await asStaff(1, { search: '' }))).status, 200);
});

const whatsappMode = () => savePaymentSettings(1, { mode: 'WHATSAPP', whatsapp: '919800000000', upiId: 'club@bank', upiName: null });
const received = (amountPaise: number, over: Partial<ManualPayment> = {}): ManualPayment => ({ method: 'cash', reference: null, amountPaise, ...over });
const upi = (reference: string, amountPaise = 50000) => received(amountPaise, { method: 'upi', reference });
async function issuerAccount() {
  await createStaff(1, 'issuer@example.test', 'ISSUER');
  return (await listStaff()).find(({ role }) => role === 'ISSUER')!.id;
}
async function sell(staffId: number, request = daily(), payment = received(50000 * request.quantity), details = guest()) {
  const result = await sellTickets(staffId, request, details, payment);
  assert.equal(result.status, 201, result.error);
  return result.reference!;
}

test('a WhatsApp order holds its places for hours and gets tickets only when staff confirm the money', { skip }, async () => {
  await whatsappMode();
  const order = await reserve(daily(2));
  assert.equal(order.channel, 'WHATSAPP');
  await sell(1, daily(1), received(50000), guest({ mobile: '+919876500002' }));
  assert.deepEqual((await findBookings('', 'all')).bookings.map(({ reference }) => reference)[0], order.reference);
  const minutes = (Date.parse(order.expiresAt) - Date.now()) / 60_000;
  assert.ok(minutes > 119 && minutes < 121, String(minutes));
  assert.equal(await simulatePayment(order.token), false);
  assert.equal((await startPayment(order.token)).status, 404);
  assert.equal(await readTickets(order.token), null);
  assert.equal((await issueOrder(1, order.reference, received(99900))).status, 409);
  assert.equal((await readBooking(order.token))!.status, 'PENDING_PAYMENT');
  assert.equal((await issueOrder(1, order.reference, upi('412345678901', 100000))).status, 200);
  assert.equal((await issueOrder(1, order.reference, received(100000))).status, 409);
  assert.equal((await readTickets(order.token))!.tickets.length, 2);
  const booking = (await readOfficeBooking(order.reference))!;
  assert.deepEqual([booking.payments.length, booking.payments[0].recordedBy, booking.payments[0].bankReference, booking.payments[0].method], [1, 'a@example.test', '412345678901', 'upi']);
  assert.equal((await scan((await readTickets(order.token))!.tickets[0].qr)).result, 'ALLOWED');
});

test('WhatsApp orders are limited to 10 tickets and one unpaid order per mobile number', { skip }, async () => {
  await database().query('UPDATE match_day_inventory SET capacity = 50');
  try {
    await whatsappMode();
    assert.equal((await createHold(daily(11), guest())).status, 409);
    const both = await Promise.all([createHold(daily(), guest({ mobile: '+919876501234' })), createHold(daily(), guest({ mobile: '09876501234' }))]);
    assert.deepEqual(both.map(({ status }) => status).sort(), [201, 409]);
    await reserve(daily(), guest({ mobile: '+919876500000' }));
    const open = (await findBookings('9876501234', 'orders')).bookings;
    assert.equal(open.length, 1);
    assert.equal((await releaseOrder(1, open[0].reference, 'Changed their mind')).status, 200);
    assert.equal((await issueOrder(1, open[0].reference, received(50000))).status, 409);
    await reserve(daily(), guest({ mobile: '9876501234' }));
    await sell(1, daily(12));
  } finally { await database().query('UPDATE match_day_inventory SET capacity = 15'); }
});

test('an expired order can be issued only while its places are free, and changing the mode keeps open orders', { skip }, async () => {
  await whatsappMode();
  const late = await reserve(daily(4));
  const other = await reserve(daily(4), guest({ mobile: '+919876500001' }));
  await expire(late.id);
  await expire(other.id);
  await savePaymentSettings(1, { mode: 'ONLINE', whatsapp: null, upiId: null, upiName: null });
  assert.equal((await reserve(daily())).channel, 'ONLINE');
  assert.equal((await issueOrder(1, late.reference, received(200000))).status, 200);
  await sell(1, daily(3));
  assert.deepEqual(await vipLeft(), [2, 10]);
  const refused = await issueOrder(1, other.reference, received(200000));
  assert.deepEqual([refused.status, (await readOfficeBooking(other.reference))!.payments.length], [409, 0]);
});

test('one payment reference cannot be used for two sales, and a refused sale leaves nothing behind', { skip }, async () => {
  const first = await sell(1, daily(), upi('412345678901'));
  const again = await sellTickets(2, daily(), guest(), upi('412345678901'));
  assert.equal(again.status, 409);
  assert.ok(again.error!.includes(first));
  assert.equal((await sellTickets(1, daily(), guest(), received(40000))).status, 409);
  assert.equal((await sellTickets(1, daily(), guest({ expectedPricePaise: 1 }), received(1))).status, 409);
  const results = await Promise.all(Array.from({ length: 5 }, () => sellTickets(1, daily(), guest(), upi('500000000001'))));
  assert.deepEqual(results.map(({ status }) => status).sort(), [201, 409, 409, 409, 409]);
  const [[{ holds }]] = await database().query<any[]>('SELECT COUNT(*) AS holds FROM checkout_holds');
  assert.equal(holds, 2);
  assert.deepEqual(await vipLeft(), [8, 10]);
  const upiId = { method: 'upi', amountPaise: 50000 };
  for (const reference of ['T2612161234567890', '41234567890', '', null]) assert.ok('error' in parseManualPayment({ ...upiId, reference }), String(reference));
  assert.deepEqual(parseManualPayment({ ...upiId, reference: ' 4123 4567 8901 ' }), { payment: upi('412345678901') });
});

test('a repeated sale request returns the same booking and simultaneous sales stay within capacity', { skip }, async () => {
  const request = daily(2);
  const reference = await sell(1, request);
  assert.deepEqual(await sellTickets(1, request, guest(), received(100000)), { status: 200, reference });
  assert.equal((await sellTickets(2, request, guest(), received(100000))).status, 409);
  const results = await Promise.all(Array.from({ length: 12 }, () => sellTickets(1, daily(), guest(), received(50000))));
  assert.equal(results.filter(({ status }) => status === 201).length, 8);
  assert.deepEqual(await vipLeft(), [0, 10]);
});

test('cancelling a manual sale stops its tickets, frees the places and the payment reference', { skip }, async () => {
  const reference = await sell(1, daily(2), upi('412345678901', 100000));
  const token = (await ticketLink(1, reference)).link!.split('/').pop()!;
  const [ticket] = (await readTickets(token))!.tickets;
  assert.equal((await cancelSale(1, reference, 'Wrong day')).status, 200);
  assert.equal((await cancelSale(1, reference, 'Again')).status, 409);
  assert.equal((await scan(ticket.qr)).result, 'BLOCKED');
  assert.equal((await setTicketBlocked(1, reference, 1, false, 'Trying to reopen')).status, 409);
  assert.equal(await readTickets(token), null);
  assert.deepEqual([(await readBooking(token))!.status, await vipLeft()], ['CANCELLED', [10, 10]]);
  const corrected = await sell(1, daily(2), upi('412345678901', 100000));
  assert.deepEqual(await salesByStaff(), [{ staff: 'a@example.test', bookings: 1, tickets: 2, cashPaise: 0, upiPaise: 100000, bankPaise: 0, cancelled: 1, cancelledPaise: 100000 }]);
  const csv = await exportBookings(1);
  assert.ok(csv.includes(reference) && csv.includes('"CANCELLED"') && csv.includes('"a@example.test"') && csv.includes('"412345678901"'));

  const used = (await ticketLink(1, corrected)).link!.split('/').pop()!;
  assert.equal((await scan((await readTickets(used))!.tickets[0].qr)).result, 'ALLOWED');
  assert.equal((await cancelSale(1, corrected, 'Too late')).status, 409);
  assert.equal((await readTickets(used))!.tickets.length, 2);
  const online = await reserve(daily(), guest({ mobile: '+919876500009' }));
  await simulatePayment(online.token);
  assert.equal((await cancelSale(1, online.reference, 'Not manual')).status, 409);
});

test('ticket issuers handle manual orders only', { skip }, async () => {
  const issuer = await issuerAccount();
  const online = await reserve(daily());
  await simulatePayment(online.token);
  await whatsappMode();
  const order = await reserve(daily());
  const act = async (staffId: number, reference: string, body: object) =>
    (await bookingAction(await asStaff(staffId, body), { params: Promise.resolve({ reference }) })).status;

  const listed = await (await searchRoute(await asStaff(issuer, { search: '' }))).json();
  assert.deepEqual(listed.bookings.map(({ reference }: { reference: string }) => reference), [order.reference]);
  assert.equal((await bookingRoute(await asStaff(issuer), { params: Promise.resolve({ reference: online.reference }) })).status, 404);
  assert.equal(await act(issuer, online.reference, { action: 'link' }), 404);
  assert.equal(await act(2, order.reference, { action: 'issue', method: 'cash', amountPaise: 50000 }), 403);
  assert.equal(await act(issuer, order.reference, { action: 'issue', method: 'cash', amountPaise: 50000 }), 200);
  assert.equal(await act(issuer, order.reference, { action: 'link' }), 200);
  for (const action of ['cancel', 'block', 'unblock', 'settle', 'check']) assert.equal(await act(issuer, order.reference, { action, ticket: 1, reason: 'Not allowed' }), 403, action);

  const id = randomUUID();
  const body = { id, type: 'daily', category: 'VIP', quantity: 1, date: dates[0], payment: { method: 'cash', amountPaise: 50000 },
    guest: { name: 'Walk In', mobile: '9876501234', expectedPricePaise: 50000, expectedDates: [dates[0]] } };
  const sold = await sellRoute(await asStaff(issuer, body));
  assert.equal(sold.status, 201);
  const { reference } = await sold.json();
  assert.equal((await readOfficeBooking(reference))!.payments[0].recordedBy, 'issuer@example.test');
  assert.equal((await sellRoute(await asStaff(2, body))).status, 403);
  assert.equal((await sellRoute(await asStaff(issuer, body, 'https://evil.example'))).status, 403);

  const settings = { mode: 'ONLINE' };
  for (const call of [salesRoute, settingsRoute, staffRoute, exportRoute]) assert.equal((await call(await asStaff(issuer))).status, 403);
  assert.equal((await settingsChange(await asStaff(issuer, settings))).status, 403);
  assert.equal((await staffCreate(await asStaff(issuer, { email: 'x@example.test', role: 'ISSUER' }))).status, 403);
  assert.equal((await gateRoute(await asStaff(issuer, { method: 'QR', value: 'x', requestId: randomUUID() }))).status, 403);
  assert.equal((await settingsChange(await asStaff(1, settings))).status, 200);
  assert.equal((await readPaymentSettings())!.mode, 'ONLINE');
  assert.equal((await staffCreate(await asStaff(issuer, { email: 'boss@example.test', role: 'ADMIN' }))).status, 403);
  assert.equal((await staffChange(await asStaff(issuer, { id: 1, change: 'password' }))).status, 403);
  assert.equal((await createStaff(1, 'boss@example.test', 'OWNER')).status, 400);
});

test('only the super admin manages admins, and nobody changes the super admin', { skip }, async () => {
  assert.equal((await createStaff(1, 'second@example.test', 'ADMIN')).status, 403);
  await database().query("UPDATE staff SET role = 'SUPER_ADMIN' WHERE id = 1");
  try {
    for (const name of ['second', 'third']) assert.equal((await createStaff(1, name + '@example.test', 'ADMIN')).status, 201);
    const [second, third] = (await listStaff()).filter(({ role }) => role === 'ADMIN');
    for (const call of [staffRoute, settingsRoute, salesRoute, exportRoute]) {
      assert.equal((await call(await asStaff(1))).status, 200);
      assert.equal((await call(await asStaff(second.id))).status, 200);
    }
    assert.equal((await searchRoute(await asStaff(1, { search: '' }))).status, 200);
    for (const id of [1, second.id, third.id]) assert.equal((await staffChange(await asStaff(second.id, { id, change: 'off' }))).status, 403);
    assert.equal((await createStaff(second.id, 'fourth@example.test', 'ADMIN')).status, 403);
    assert.equal((await createStaff(second.id, 'gate9@example.test', 'SCANNER')).status, 201);
    assert.equal((await createStaff(1, 'boss@example.test', 'SUPER_ADMIN')).status, 400);
    assert.equal((await updateStaff(1, 1, 'off')).status, 403);
    const session = await asStaff(second.id);
    assert.equal((await updateStaff(1, second.id, 'off')).status, 200);
    assert.equal((await staffRoute(session)).status, 401);
    assert.equal((await createStaff(second.id, 'gate10@example.test', 'SCANNER')).status, 403);
  } finally { await database().query("UPDATE staff SET role = 'ADMIN' WHERE id = 1"); }
});

// Puts the two match days back, because later tests rely on them.
async function withDayChanges(run: () => Promise<void>) {
  try { await run(); } finally {
    await database().query('DELETE FROM admissions');
    await database().query("UPDATE match_days SET local_date = '2099-05-01' WHERE id = 1");
    for (const [index, date] of dates.entries()) {
      await database().query("UPDATE match_days SET local_date = ?, status = 'PUBLISHED', schedule_note = NULL, previous_date = NULL, gate_open = NULL, gate_close = NULL WHERE id = ?", [date, index + 1]);
    }
    await database().query('UPDATE match_day_inventory SET printed_reserved = 5, capacity = 15');
    await database().query('UPDATE tournaments SET start_date = ?, end_date = ?', dates);
  }
}
const paidTicket = async (request: HoldRequest = daily(), details = guest()) => {
  const booking = await reserve(request, details);
  assert.ok(await simulatePayment(booking.token));
  return { ...booking, tickets: (await readTickets(booking.token))!.tickets };
};
const seasonPass = () => paidTicket({ ...daily(), type: 'season', date: null }, guest({ expectedPricePaise: 80000, expectedDates: dates }));
const at = (date: string) => ({ date, gateOpen: null, gateClose: null });

test('a sold ticket works on the rescheduled date with the same codes, and not on the old date', { skip }, async () => withDayChanges(async () => {
  const sold = await paidTicket(daily(2));
  const pass = await seasonPass();
  assert.equal((await scan(sold.tickets[1].qr)).result, 'ALLOWED');
  assert.deepEqual(await moveDay(1, dates[0], at('2099-01-09'), 'Rain', false), { status: 200, date: '2099-01-09' });

  const after = (await readTickets(sold.token))!;
  assert.deepEqual(after.tickets, sold.tickets);
  assert.deepEqual(after.booking.dates, ['2099-01-09']);
  assert.deepEqual(after.booking.notes, [{ date: '2099-01-09', note: 'Moved from 2 Jan. Rain' }]);
  assert.equal(Buffer.from(await ticketPdf(after)).subarray(0, 5).toString(), '%PDF-');

  const old = await scan(sold.tickets[0].qr);
  assert.deepEqual([old.result, old.nextDate], ['WRONG_DAY', '2099-01-09']);
  const results = [];
  for (const qr of [sold.tickets[0].qr, sold.tickets[0].qr, sold.tickets[1].qr, pass.tickets[0].qr, pass.tickets[0].qr]) results.push((await scan(qr, { date: '2099-01-09' })).result);
  assert.deepEqual(results, ['ALLOWED', 'ALREADY_USED', 'ALREADY_USED', 'ALLOWED', 'ALREADY_USED']);
  assert.equal((await scan(pass.tickets[0].qr, { date: dates[1] })).result, 'ALLOWED');
  const catalog = (await readCatalog())!;
  assert.deepEqual([catalog.tournament.endDate, catalog.days.map(({ date }) => date)], ['2099-01-09', [dates[1], '2099-01-09']]);
}));

test('a day cannot move to a taken or past date, or while someone is paying', { skip }, async () => withDayChanges(async () => {
  assert.equal((await moveDay(1, dates[0], at(dates[1]), 'Rain', false)).status, 409);
  assert.equal((await moveDay(1, dates[0], at('2020-01-01'), 'Rain', false)).status, 400);
  assert.equal((await moveDay(1, dates[0], at(dates[0]), 'Rain', false)).status, 400);
  assert.equal((await moveDay(1, '2099-01-20', at('2099-01-21'), 'Rain', false)).status, 404);
  const paying = await reserve(daily());
  assert.equal((await moveDay(1, dates[0], at('2099-01-09'), 'Rain', false)).status, 409);
  assert.equal((await cancelDay(1, dates[0], dates[1], 'Rain', false)).status, 409);
  await expire(paying.id);
  assert.equal((await moveDay(1, dates[0], { ...at(dates[0]), gateOpen: '17:00:00' }, 'Later start', false)).status, 200);
}));

test('cancelling a day moves unused daily tickets only when the new day has room', { skip }, async () => withDayChanges(async () => {
  const sold = await paidTicket(daily(3));
  const used = await paidTicket();
  const pass = await seasonPass();
  assert.equal((await scan(used.tickets[0].qr)).result, 'ALLOWED');
  assert.equal((await cancelDay(1, dates[0], null, 'Rain', false)).status, 400);
  // The second day has 9 places left and needs 3 tickets plus the 5 printed ones.
  await database().query('UPDATE match_day_inventory SET capacity = 13 WHERE match_day_id = 2');
  const full = await cancelDay(1, dates[0], dates[1], 'Rain', false);
  assert.equal(full.status, 409);
  assert.match(full.error!, /1 more VIP/);
  assert.deepEqual((await readBooking(sold.token))?.dates, [dates[0]]);

  await database().query('UPDATE match_day_inventory SET capacity = 14 WHERE match_day_id = 2');
  assert.deepEqual(await cancelDay(1, dates[0], dates[1], 'Rain', false), { status: 200, moved: 3 });
  assert.deepEqual(await vipLeft(), [0]);
  assert.equal((await cancelDay(1, dates[0], dates[1], 'Rain', false)).status, 409);
  assert.deepEqual((await readTickets(sold.token))!.tickets, sold.tickets);
  assert.deepEqual((await readBooking(sold.token))?.notes, [{ date: dates[1], note: 'Moved from 2 Jan. Rain' }]);
  assert.equal((await scan(sold.tickets[0].qr)).result, 'WRONG_DAY');
  assert.equal((await scan(sold.tickets[0].qr, { date: dates[1] })).result, 'ALLOWED');
  assert.equal((await scan(used.tickets[0].qr, { date: dates[1] })).result, 'ALREADY_USED');
  assert.equal((await scan(pass.tickets[0].qr)).result, 'WRONG_DAY');
  const entries = [];
  for (let i = 0; i < 2; i++) entries.push((await scan(pass.tickets[0].qr, { date: dates[1] })).result);
  assert.deepEqual(entries, ['ALLOWED', 'ALREADY_USED']);
  assert.deepEqual((await readBooking(pass.token))?.dates, [dates[1]]);
  assert.equal(Buffer.from(await ticketPdf((await readTickets(pass.token))!)).subarray(0, 5).toString(), '%PDF-');
}));

test('a pass with no other match day moves with the daily tickets', { skip }, async () => withDayChanges(async () => {
  await database().query("UPDATE match_days SET status = 'DRAFT' WHERE id = 2");
  const pass = await paidTicket({ ...daily(), type: 'season', date: null }, guest({ expectedPricePaise: 80000, expectedDates: [dates[0]] }));
  await database().query("UPDATE match_days SET status = 'PUBLISHED' WHERE id = 2");
  assert.deepEqual(await cancelDay(1, dates[0], dates[1], 'Rain', false), { status: 200, moved: 1 });
  assert.equal((await scan(pass.tickets[0].qr, { date: dates[1] })).result, 'ALLOWED');
}));

test('people who entered before the rain can enter once more on the new date', { skip }, async () => withDayChanges(async () => {
  const sold = await paidTicket(daily(2));
  const pass = await seasonPass();
  for (const qr of [sold.tickets[0].qr, pass.tickets[0].qr]) assert.equal((await scan(qr)).result, 'ALLOWED');
  // Only the gate time changed, so this is still the same visit.
  assert.equal((await moveDay(1, dates[0], { ...at(dates[0]), gateOpen: '17:00:00' }, 'Rain', true)).status, 200);
  assert.equal((await scan(sold.tickets[0].qr)).result, 'ALREADY_USED');

  assert.equal((await moveDay(1, dates[0], at('2099-01-09'), 'Rain', true)).status, 200);
  assert.equal((await onClock('2099-01-09', () => gateSummary(2)))?.entries, 0);
  assert.equal((await scan(sold.tickets[0].qr)).result, 'WRONG_DAY');
  for (const qr of [sold.tickets[0].qr, sold.tickets[1].qr, pass.tickets[0].qr]) {
    assert.equal((await scan(qr, { date: '2099-01-09' })).result, 'ALLOWED');
    assert.equal((await scan(qr, { date: '2099-01-09' })).result, 'ALREADY_USED');
  }
  assert.deepEqual((await readOfficeBooking(sold.reference))!.tickets[0].entries.map(({ counts }) => counts), [false, true]);
}));

test('re-entry also works after a cancelled day, and a refused change keeps entries used', { skip }, async () => withDayChanges(async () => {
  const sold = await paidTicket();
  assert.equal((await scan(sold.tickets[0].qr)).result, 'ALLOWED');
  await database().query('UPDATE match_day_inventory SET capacity = 10 WHERE match_day_id = 2');
  assert.equal((await cancelDay(1, dates[0], dates[1], 'Rain', true)).status, 409);
  assert.equal((await scan(sold.tickets[0].qr)).result, 'ALREADY_USED');
  await database().query('UPDATE match_day_inventory SET capacity = 15 WHERE match_day_id = 2');
  assert.deepEqual(await cancelDay(1, dates[0], dates[1], 'Rain', true), { status: 200, moved: 1 });
  const results = [];
  for (let i = 0; i < 2; i++) results.push((await scan(sold.tickets[0].qr, { date: dates[1] })).result);
  assert.deepEqual(results, ['ALLOWED', 'ALREADY_USED']);
}));

test('the customer list covers affected bookings and drafts, and only admins change days', { skip }, async () => withDayChanges(async () => {
  const sold = await paidTicket();
  const pass = await seasonPass();
  await whatsappMode();
  const draft = await reserve(daily());
  const change = async (staffId: number, body: object) => changeDay(await asStaff(staffId, { date: dates[0], ...body }));
  assert.equal((await change(2, { action: 'move', newDate: '2099-01-09', note: 'Rain' })).status, 403);
  assert.equal((await change(1, { action: 'move', newDate: '2099-01-09', note: '' })).status, 400);
  assert.equal((await change(1, { action: 'move', newDate: 'soon', note: 'Rain' })).status, 400);
  assert.equal((await change(1, { action: 'cancel', replacement: dates[1], note: 'Rain' })).status, 200);
  assert.equal((await changeList(await asStaff(2))).status, 403);
  const told = async () => Object.fromEntries((await dayCustomers(dates[0]))!.map(({ reference, date, told }) => [reference, [date, told]]));
  assert.deepEqual(await told(), { [sold.reference]: [dates[1], false], [draft.reference]: [dates[1], false], [pass.reference]: [dates[0], false] });
  assert.equal(await markTold(dates[0], sold.reference), true);
  assert.equal((await told())[sold.reference][1], true);
  assert.equal((await issueOrder(1, draft.reference, received(50000))).status, 200);
  // A later change means everyone has to be told again.
  assert.equal((await moveDay(1, dates[1], at('2099-01-05'), 'Rain again', false)).status, 200);
  assert.ok((await dayCustomers('2099-01-05'))!.every(({ told }) => !told));
  const [[{ changes }]] = await database().query<any[]>("SELECT COUNT(*) AS changes FROM audit_log WHERE action LIKE 'match_day_%'");
  assert.equal(changes, 2);
}));

test('payment settings need a usable WhatsApp number and UPI ID', () => {
  const parse = (body: object) => parsePaymentSettings({ mode: 'WHATSAPP', whatsapp: '98000 00000', ...body });
  assert.deepEqual(parse({ upiId: 'my.club-1@okbank' }), { settings: { mode: 'WHATSAPP', whatsapp: '919800000000', upiId: 'my.club-1@okbank', upiName: null } });
  for (const bad of [{ whatsapp: '' }, { whatsapp: '12345' }, { whatsapp: 'call me 9800000000' }, { upiId: 'person@example.com&am=1' }, { upiId: 'nobank' }, { mode: 'BOTH' }]) assert.ok('error' in parse(bad), JSON.stringify(bad));
  assert.ok('settings' in parsePaymentSettings({ mode: 'ONLINE' }));
});

test('a test event can be started, prepared around, and disabled without touching the real event', { skip }, async () => {
  const now = new Date(Date.now() + 5.5 * 3_600_000).toISOString().slice(0, 10);
  const staffRequest = async (id: number, path: string, method = 'GET', body?: object) => new Request('http://localhost:3000' + path, {
    method, body: body && JSON.stringify(body), headers: { cookie: 'courtside_staff=' + await createSession(id), origin: 'http://localhost:3000' },
  });
  await database().query("INSERT INTO staff (id, email, password_hash, role) VALUES (50, 'super@example.test', 'x', 'SUPER_ADMIN')");
  try {
    for (const id of [1, 2]) assert.equal((await eventsRoute(await staffRequest(id, '/api/admin/events', 'POST', { action: 'start_test' }))).status, 403);
    assert.equal((await disableTestEvent()).status, 409);
    assert.equal((await eventsRoute(await staffRequest(50, '/api/admin/events', 'POST', { action: 'start_test' }))).status, 200);
    assert.equal((await startTestEvent()).status, 409);
    const catalog = (await readCatalog())!;
    assert.deepEqual([catalog.tournament.test, catalog.tournament.startDate, catalog.days[0].availability.VIP.remaining], [true, now, 50]);

    const practice: HoldRequest = { id: randomUUID(), type: 'daily', category: 'VIP', date: now, quantity: 2 };
    const sale = { method: 'cash', reference: null, amountPaise: 100000 } as const;
    const sold = await sellTickets(1, practice, guest({ expectedDates: [now] }), sale);
    assert.equal(sold.status, 201, sold.error);
    const token = (await ticketLink(1, sold.reference!)).link!.split('/').pop()!;
    const set = (await readTickets(token))!;
    assert.equal(set.test, true);
    assert.deepEqual(set.tickets.map(({ serial }) => serial), [1351, 1352]);
    const gate = (value: string) => scanTicket({ staffId: 2, method: 'QR', value, requestId: randomUUID() });
    assert.equal((await gate(set.tickets[0].qr)).result, 'ALLOWED');
    await database().query("UPDATE tournaments SET order_mode = 'WHATSAPP', whatsapp_number = '919800000000' WHERE active");
    const draft = await reserve({ ...practice, id: randomUUID(), quantity: 1 }, guest({ expectedDates: [now] }));

    // The real event can be prepared while it is hidden, and is not mixed up with the live one.
    const days = async (event: string) => (await (await daysRoute(await staffRequest(1, '/api/admin/match-days?event=' + event))).json()).days.map(({ date }: { date: string }) => date);
    assert.deepEqual([await days('real'), (await days('live'))[0]], [dates, now]);
    const [[{ id: testId }]] = await database().query<any[]>('SELECT id FROM tournaments WHERE active');
    const price = async (event: number, pricePaise: number) => (await inventoryRoute(await staffRequest(1, '/api/admin/inventory?event=' + event, 'PUT', { type: 'season', category: 'VIP', pricePaise, salesOpen: true }))).status;
    assert.equal(await price(1, 81000), 200);

    const starts = async () => (await database().query<any[]>('SELECT serial_start AS start FROM tournaments ORDER BY id'))[0].map(({ start }) => start);
    assert.deepEqual(await starts(), [8041, 1351]);
    assert.equal((await disableTestEvent(50)).status, 200);
    const after = (await readCatalog())!;
    assert.deepEqual([after.tournament.test, after.tournament.startDate, after.season.VIP.pricePaise], [false, dates[0], 81000]);
    // A page still showing the test event must not change the real one.
    assert.equal(await price(testId, 100), 409);
    const refused = await gate(set.tickets[1].qr);
    assert.deepEqual([refused.result, refused.name], ['EVENT_DISABLED', undefined]);
    assert.equal((await createHold({ ...practice, id: randomUUID() }, guest({ expectedDates: [now] }))).status, 409);
    assert.equal((await sellTickets(1, { ...practice, id: randomUUID() }, guest({ expectedDates: [now] }), sale)).status, 409);
    assert.equal((await issueOrder(1, draft.reference, { ...sale, amountPaise: 50000 })).status, 404);
    assert.equal(await readTickets(token), null);
    assert.equal((await readBooking(token))!.closed, true);
    assert.equal((await findBookings('', 'all')).bookings.length, 0);

    // Once real customers have booked, a test event may not take the real one off the website.
    await reserve(daily());
    assert.equal((await startTestEvent(50)).status, 409);
  } finally {
    const test = "(SELECT id FROM (SELECT id FROM tournaments WHERE kind = 'TEST') AS t)";
    for (const table of ['scan_attempts', 'admissions', 'audit_log', 'tickets', 'payments', 'bookings', 'checkout_holds']) await database().query('DELETE FROM ??', [table]);
    await database().query(`DELETE i FROM match_day_inventory AS i JOIN match_days AS d ON d.id = i.match_day_id WHERE d.tournament_id IN ${test}`);
    for (const table of ['season_products', 'match_days']) await database().query(`DELETE FROM ?? WHERE tournament_id IN ${test}`, [table]);
    await database().query("DELETE FROM tournaments WHERE kind = 'TEST'");
    await database().query('UPDATE tournaments SET active = TRUE');
    await database().query('UPDATE season_products SET price_paise = 80000');
  }
});

test('customers without an email can book and do not share one attempt limit', { skip }, async () => {
  const before = process.env.CHECKOUT_HOLDS_ENABLED;
  process.env.CHECKOUT_HOLDS_ENABLED = 'true';
  try {
    const book = async (mobile: string) => await holdRoute(new Request('http://localhost:3000/api/checkout/holds', {
      method: 'POST', headers: { origin: 'http://localhost:3000', 'content-type': 'application/json' },
      body: JSON.stringify({ ...daily(), guest: { ...guest({ mobile }), email: '', acceptPolicy: true } }),
    }));
    // Different customers: one refused for the same email limit would show up after the tenth.
    const replies = [];
    for (let i = 0; i < 12; i++) replies.push(await book('+9198000000' + (10 + i)));
    assert.ok(replies.every(({ status }) => status !== 429 && status !== 400), replies.map(({ status }) => status).join());
    assert.ok(replies[0].ok);
    const { hold } = await replies[0].json();
    assert.equal((await readBooking(hold.token))!.email, '');
  } finally {
    if (before === undefined) delete process.env.CHECKOUT_HOLDS_ENABLED; else process.env.CHECKOUT_HOLDS_ENABLED = before;
  }
});

test('customers book at most 10 tickets at a time, while staff can sell more', { skip }, async () => {
  await database().query('UPDATE match_day_inventory SET capacity = 50');
  try {
    const refused = await createHold(daily(11), guest({ expectedPricePaise: 50000 }));
    assert.deepEqual([refused.status, 'error' in refused && refused.error], [409, 'You can book up to 10 tickets at a time.']);
    await reserve(daily(10));
    await sell(1, daily(12));
  } finally { await database().query('UPDATE match_day_inventory SET capacity = 15'); }
});

test('a payment still gives tickets when its event is no longer on the website', { skip }, async () => {
  const hold = await reserve(daily(2));
  const orderId = await openOrder(hold.token);
  charge(orderId);
  await database().query('UPDATE tournaments SET active = FALSE WHERE id = 1');
  try {
    assert.equal((await notify(orderId)).status, 200);
    assert.equal((await ticketRows(hold.id)).length, 2);
  } finally { await database().query('UPDATE tournaments SET active = TRUE WHERE id = 1'); }
});
