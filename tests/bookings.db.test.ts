import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createHmac, randomUUID } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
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
import { GET as inventoryList, PATCH as dailySwitch, PUT as inventoryRoute } from '../app/api/admin/inventory/route.ts';
import { GET as daysRoute } from '../app/api/admin/match-days/route.ts';
import { artwork, ticketTexts } from '../src/ticket-design.ts';
import { ticketPdf, ticketSheets } from '../src/ticket-pdf.ts';
import { readTickets } from '../src/tickets.ts';
import { listPrintable, printTickets, type PrintChoice } from '../src/ticket-print.ts';
import { ticketList } from '../src/ticket-list.ts';
import { GET as ticketListRoute } from '../app/api/admin/ticket-list/route.ts';
import type { Pass } from '../src/pass-names.ts';
import { readPasses } from '../src/passes.ts';
import { GET as passList, POST as passGive, PUT as passSeats } from '../app/api/admin/passes/route.ts';
import { readTicketNumbers } from '../src/ticket-numbers.ts';
import { GET as numbersRoute, PUT as numbersChange } from '../app/api/admin/ticket-numbers/route.ts';
import { GET as printRoute } from '../app/api/admin/print/route.ts';
import { POST as backupRoute } from '../app/api/admin/backup/route.ts';
import { PDFDocument } from 'pdf-lib';
import { codeHash, qrHash, ticketCode, ticketQrToken } from '../src/ticket-keys.ts';
import { changeAgents, couponAgents, readAgents } from '../src/agents.ts';
import { GET as agentsRoute, POST as agentsChange } from '../app/api/admin/agents/route.ts';
import { gateList, gateListCsv, savePaperEntries } from '../src/gate-list.ts';
import { GET as gateListRoute, POST as paperRoute } from '../app/api/admin/gate-list/route.ts';
import { GET as scannedRoute } from '../app/api/admin/scanned/route.ts';
import { gateSummary, scanTicket, setManualCode, type ScanRequest } from '../src/gate.ts';
import { csvCell, exportBookings, findBookings, readOfficeBooking, resolvePayment, setTicketBlocked, ticketLink } from '../src/office.ts';
import { createStaff, listStaff, updateStaff } from '../src/staff-accounts.ts';
import { createSession, getStaff } from '../src/staff.ts';
import { localDate } from '../src/schedule.ts';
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
import { cancelSale, issueOrder, parseManualPayment, releaseOrder, salesByStaff, sellFromCoupons, sellTickets, type ManualPayment } from '../src/manual-sales.ts';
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
  for (const table of ['agent_sold_coupons', 'agent_payments', 'admissions', 'scan_attempts', 'audit_log', 'attempt_limits', 'tickets', 'payments', 'bookings']) await database().query('DELETE FROM ??', [table]);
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
  if (!clocks++) mock.timers.enable({ apis: ['Date'], now: Date.parse(date.includes('T') ? date : date + 'T06:00:00Z') });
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
  // A new phone never chose a gate, so it sends an empty list.
  assert.equal(await post({ gate: [] }), 'WRONG_GATE');
  assert.equal((await updateStaff(1, id, 'gate', 'VIP')).status, 400);
  assert.equal((await updateStaff(1, 1, 'gate', ['VIP'])).status, 403);
  assert.equal((await updateStaff(1, id, 'gate', [])).status, 200);
  assert.equal((await account()).gate, null);
  // Now the phone has to choose.
  assert.equal(await post({ gate: [] }), undefined);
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

test('tickets print in number order with 1, 2, 4 or 8 on an A4 page', { skip }, async () => {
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
  assert.deepEqual(await print({ perPage: 8 }), [6, 8041, 8047, 1, true]);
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
  assert.deepEqual(await salesByStaff(), [{ staff: 'a@example.test', bookings: 1, tickets: 2, cashPaise: 0, upiPaise: 100000, bankPaise: 0, agentPaise: 0, cancelled: 1, cancelledPaise: 100000 }]);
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

test('only the super admin can download a backup, and a failed copy is never handed out', { skip }, async (t) => {
  const { token } = await paidTicket(daily(), guest({ name: 'Backup Buyer മലയാളം' }));
  const issuer = await issuerAccount();
  const signedOut = new Request('http://localhost:3000/api', { method: 'POST', headers: { origin: 'http://localhost:3000' } });
  assert.equal((await backupRoute(signedOut)).status, 401);
  for (const id of [1, 2, issuer]) assert.equal((await backupRoute(await asStaff(id, {}))).status, 403);
  await database().query("UPDATE staff SET role = 'SUPER_ADMIN' WHERE id = 1");
  const program = process.env.MYSQLDUMP;
  const downloads = async () => (await database().query<any[]>("SELECT * FROM audit_log WHERE action = 'backup_downloaded'"))[0].length;
  try {
    assert.equal((await backupRoute(await asStaff(1, {}, 'https://evil.example'))).status, 403);
    const log = mock.method(console, 'error', () => {});
    // Node itself runs, but it does not write a database copy.
    for (const broken of ['no-such-program', process.execPath]) {
      process.env.MYSQLDUMP = broken;
      const refused = await backupRoute(await asStaff(1, {}));
      assert.equal(refused.status, 500);
      assert.match((await refused.json()).error, /could not be made/);
    }
    assert.ok(log.mock.calls.every(({ arguments: [, text] }) => !String(text).includes(decodeURIComponent(new URL(url!).password))));
    log.mock.restore();
    assert.equal(await downloads(), 0);
    if (program) process.env.MYSQLDUMP = program; else delete process.env.MYSQLDUMP;
    try { execFileSync(program || 'mysqldump', ['--version']); } catch { t.diagnostic('mysqldump was not found, so the file itself was not checked.'); return; }

    const response = await backupRoute(await asStaff(1, {}));
    assert.equal(response.status, 200);
    assert.match(response.headers.get('Content-Disposition')!, /^attachment; filename="finser-backup-\d{4}-\d\d-\d\d-\d{4}\.sql\.gz"$/);
    assert.match(response.headers.get('Cache-Control')!, /no-store/);
    const copy = gunzipSync(Buffer.from(await response.arrayBuffer())).toString('utf8');
    const [tables] = await database().query<any[]>('SELECT table_name AS name FROM information_schema.tables WHERE table_schema = DATABASE()');
    for (const { name } of tables) assert.ok(copy.includes('CREATE TABLE `' + name + '`'), name);
    assert.ok(copy.includes('Backup Buyer മലയാളം'));
    // The private links and QR codes are made from APP_SECRET, so neither may be in the file.
    assert.ok(!copy.includes(token) && !copy.includes(process.env.APP_SECRET!));
    assert.equal(await downloads(), 1);
  } finally {
    if (program) process.env.MYSQLDUMP = program; else delete process.env.MYSQLDUMP;
    await database().query("UPDATE staff SET role = 'ADMIN' WHERE id = 1");
  }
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

test('agents keep their coupon books, sold coupons and money received', { skip }, async () => {
  const change = async (action: string, body: object = {}) => {
    const result = await changeAgents(1, { action, ...body });
    return 'error' in result ? result.error : 'ok';
  };
  const head = 'Leader,Agent,Mobile,Price,Book,First coupon,Last coupon\r\n';
  // A mistake anywhere saves nothing, so the corrected file can be loaded again.
  assert.match(await change('load', { text: head + 'Lead A,One,9876543210,1000,1,1,15\r\nLead A,Two,,1000,2,15,30\r\n' }), /^Line 3: .*Book 1 \(1–15\), which One already has\. Nothing was saved\.$/);
  assert.match(await change('load', { text: head + 'Lead A,One,12345,1000,1,1,15' }), /^Line 2: 12345 is not a valid/);
  assert.deepEqual((await readAgents()).leaders, []);
  // Both prices use the same book and coupon numbers.
  assert.equal(await change('load', { text: '\ufeff' + head + 'Lead A,One,9876543210,1000,1,1,15\r\nLead A,One,9876543210,1500,1,1,10\r\nLead B,"Two",-,1000,2,16,30\r\n' }), 'ok');
  assert.match(await change('load', { text: head + 'Lead C,Three,,1000,3,31,45' }), /already has agents/);

  let data = await readAgents();
  const [one, two] = data.agents;
  assert.deepEqual([data.leaders.length, one.name, one.mobile, two.name, two.mobile], [2, 'One', '+919876543210', 'Two', null]);
  assert.deepEqual(data.books.map(({ agentId, pricePaise, number, first, last }) => [agentId, pricePaise, number, first, last]),
    [[one.id, 100000, 1, 1, 15], [two.id, 100000, 2, 16, 30], [one.id, 150000, 1, 1, 10]]);

  const [book] = data.books;
  // Two admins each send only what they changed.
  assert.deepEqual(await Promise.all([change('sold', { bookId: book.id, added: [1, 2], removed: [] }), change('sold', { bookId: book.id, added: [2, 3], removed: [] })]), ['ok', 'ok']);
  assert.equal(await change('sold', { bookId: book.id, added: [], removed: [1] }), 'ok');
  assert.equal(await change('sold', { bookId: book.id, added: [4, 16], removed: [] }), 'Coupon 16 is not in this book.');
  const payment = { id: randomUUID(), agentId: one.id, amount: 1500, note: 'cash' };
  assert.deepEqual([await change('payment', payment), await change('payment', payment)], ['ok', 'ok']);
  assert.match(await change('payment', { ...payment, id: randomUUID(), amount: -5 }), /whole rupees/);
  data = await readAgents();
  assert.deepEqual(data.books[0].sold, [2, 3]);
  assert.deepEqual(data.payments.map(({ agentId, amountPaise, note }) => [agentId, amountPaise, note]), [[one.id, 150000, 'cash']]);

  // The same book or an overlapping coupon range cannot be given out twice, even at the same moment.
  assert.match(await change('book', { agentId: two.id, price: 1000, number: 9, first: 15, last: 20 }), /clashes/);
  const both = await Promise.all([one, two].map(({ id }) => change('book', { agentId: id, price: 1000, number: 3, first: 31, last: 45 })));
  assert.deepEqual(both.map((text) => text === 'ok').sort(), [false, true]);
  assert.match(await change('book', { agentId: two.id, price: 1000, number: 4, first: 60, last: 46 }), /after the first/);

  assert.match(await change('removeBook', { id: book.id }), /sold coupons/);
  assert.match(await change('removeAgent', { id: one.id }), /books or payments/);
  assert.match(await change('removeLeader', { id: data.leaders[0].id }), /still has agents/);
  assert.equal(await change('removePayment', { id: payment.id }), 'ok');
  assert.equal(await change('leader', { name: 'lead a' }), 'This name is already in the list.');
  assert.equal(await change('leader', { name: 'Lead C', mobile: '9876543211' }), 'ok');
  assert.equal(await change('agent', { id: two.id, name: 'Two B', mobile: '09876543212', leaderId: (await readAgents()).leaders[2].id }), 'ok');
  assert.equal(await change('removeLeader', { id: data.leaders[1].id }), 'ok');
  assert.equal(await change('constructor'), 'Choose a change.');
  data = await readAgents();
  assert.deepEqual([data.agents[1].name, data.agents[1].mobile, data.payments.length], ['Two B', '+919876543212', 0]);

  // Only admins see the agents, and only from the app's own pages.
  const { insertId } = (await database().query("INSERT INTO staff (email, password_hash, role) VALUES ('agents-issuer@example.test', 'x', 'ISSUER')"))[0] as { insertId: number };
  const call = async (id: number, origin?: string) => {
    const headers = { cookie: 'courtside_staff=' + await createSession(id), ...(origin ? { origin } : {}) };
    return (origin ? await agentsChange(new Request('http://localhost:3000/api', { method: 'POST', headers, body: '{"action":"leader","name":"X"}' })) : await agentsRoute(new Request('http://localhost:3000/api', { headers }))).status;
  };
  assert.deepEqual([await call(insertId), await call(insertId, 'http://localhost:3000'), await call(1, 'https://evil.example'), await call(1), await call(1, 'http://localhost:3000')], [403, 403, 403, 200, 200]);
});

test('an agent coupon gives one season ticket for its exact price', { skip }, async () => {
  for (const table of ['agent_payments', 'agent_books', 'agents', 'agent_leaders']) await database().query('DELETE FROM ??', [table]);
  // Six Gallery and two Chair seats on both days, with no season price and no daily sales.
  for (const day of [1, 2]) await database().query("INSERT INTO match_day_inventory VALUES (?, 'Gallery', 6, 0, 10000, FALSE), (?, 'Chair', 2, 0, 20000, FALSE)", [day, day]);
  try {
    assert.ok('ok' in await changeAgents(1, { action: 'load', text: 'Lead,Seller,,1000,7,91,105\nLead,Seller,,1500,7,61,70' }));
    const [gallery, chair] = (await readAgents()).books;
    const buyer = (over: Partial<GuestCheckout> = {}) => guest({ name: 'Buyer', mobile: '+919876543210', email: '', policyVersion: 'staff-sale', expectedPricePaise: 100000, expectedDates: dates, ...over });
    const issue = (coupons: number[], over = {}, details = buyer(), payment = received(coupons.length * details.expectedPricePaise)) => sellFromCoupons(1, { id: randomUUID(), bookId: gallery.id, coupons, ...over }, details, payment);

    // A season ticket needs every day of the event, and the real event.
    await database().query("UPDATE match_days SET status = 'DRAFT' WHERE id = 2");
    assert.equal((await issue([91])).error, 'Publish every match day before issuing season tickets. Missing: 3 Jan.');
    await database().query("UPDATE match_days SET status = 'PUBLISHED' WHERE id = 2");
    await database().query("UPDATE tournaments SET kind = 'TEST' WHERE id = 1");
    assert.match((await issue([91])).error!, /test event is live/);
    await database().query("UPDATE tournaments SET kind = 'REAL' WHERE id = 1");

    // Two people issue the same coupon together, and one of them sends the request twice.
    const both = await Promise.all([issue([91]), issue([91])]);
    assert.deepEqual(both.map(({ status }) => status).sort(), [201, 409]);
    assert.match(both.find(({ error }) => error)!.error!, /^Coupon 91 already has a QR ticket, booking SV/);
    const id = randomUUID();
    const [first, again] = [await issue([92, 93], { id }), await issue([92, 93], { id })];
    assert.deepEqual([first.status, again.status, again.reference], [201, 200, first.reference]);

    const booking = (await readOfficeBooking(first.reference!))!;
    assert.deepEqual([booking.type, booking.category, booking.quantity, booking.amountPaise, booking.dates, booking.payments[0].method], ['season', 'Gallery', 2, 200000, dates, 'cash']);
    assert.equal(booking.history[0].reason, 'Agent Seller, ₹1000 Book 7, coupons 92, 93');
    const [ticket] = (await readTickets((await ticketLink(1, first.reference!)).link!.split('/').pop()!))!.tickets;
    // The gate lets the buyer in, and a ticket that was used cannot be cancelled to free its coupon.
    const winner = both.find(({ status }) => status === 201)!.reference!;
    const [entered] = (await readTickets((await ticketLink(1, winner)).link!.split('/').pop()!))!.tickets;
    assert.equal((await scan(entered.qr)).result, 'ALLOWED');
    assert.equal((await cancelSale(1, winner, 'Too late')).status, 409);

    // A coupon ticked as sold earlier can still get its ticket, and is counted once.
    assert.ok('ok' in await changeAgents(1, { action: 'sold', bookId: gallery.id, added: [94], removed: [] }));
    assert.equal((await issue([94])).status, 201);
    let [book] = (await readAgents()).books;
    assert.deepEqual([book.sold, book.issued], [[91, 92, 93, 94], [91, 92, 93, 94]]);
    assert.deepEqual(await changeAgents(1, { action: 'sold', bookId: gallery.id, added: [], removed: [92] }), { error: 'Coupon 92 has a QR ticket. Cancel that booking first.' });

    // The coupon price must match, the coupon must be in the book, and seats are never oversold.
    assert.equal((await issue([95], {}, buyer({ expectedPricePaise: 1 }))).status, 409);
    assert.equal((await issue([106])).error, 'Coupon 106 is not in this book.');
    assert.equal((await issue([95, 96, 97])).error, 'Please reduce the ticket quantity.');
    assert.equal((await issue([61], { bookId: chair.id }, buyer({ expectedPricePaise: 150000 }))).status, 201);
    assert.deepEqual((await salesByStaff()).map(({ tickets, cashPaise, agentPaise }) => [tickets, cashPaise, agentPaise]), [[5, 550000, 0]]);
    assert.ok((await exportBookings(1)).includes('"Seller: coupon 92, 93"'));

    // Cancelling frees the coupons and the seats.
    assert.equal((await cancelSale(1, first.reference!, 'Wrong buyer')).status, 200);
    [book] = (await readAgents()).books;
    assert.deepEqual([book.sold, (await scan(ticket.qr)).result], [[91, 94], 'BLOCKED']);
    assert.equal((await issue([92, 93, 95, 96])).status, 201);
    assert.equal((await issue([97])).error, 'This category is sold out.');

    // Ticket issuers can do this, without seeing mobile numbers or money. Scanners cannot.
    const { insertId } = (await database().query("INSERT INTO staff (email, password_hash, role) VALUES ('coupon-issuer@example.test', 'x', 'ISSUER')"))[0] as { insertId: number };
    const headers = async (staff: number) => ({ origin: 'http://localhost:3000', cookie: 'courtside_staff=' + await createSession(staff) });
    const list = async (staff: number) => await salesRoute(new Request('http://localhost:3000/api/admin/sales?agents', { headers: await headers(staff) }));
    assert.deepEqual(Object.keys((await (await list(insertId)).json()).agents[0]), ['id', 'name', 'leader', 'books']);
    assert.equal((await couponAgents())[0].leader, 'Lead');
    assert.equal((await list(2)).status, 403);
    const send = async (body: object) => (await sellRoute(new Request('http://localhost:3000/api/admin/sales', { method: 'POST', headers: await headers(insertId), body: JSON.stringify(body) }))).status;
    const request = { id: randomUUID(), bookId: chair.id, coupons: [62], payment: { method: 'cash', amountPaise: 150000 }, guest: { name: 'Buyer', mobile: '9876543210', email: '', expectedPricePaise: 150000, expectedDates: dates } };
    assert.deepEqual([await send({ ...request, coupons: [62, 62] }), await send({ ...request, coupons: [] }), await send({ ...request, payment: undefined }), await send(request)], [400, 400, 400, 201]);
  } finally {
    await database().query("UPDATE tournaments SET kind = 'REAL' WHERE id = 1");
    await database().query("UPDATE match_days SET status = 'PUBLISHED' WHERE id = 2");
    await database().query("DELETE FROM match_day_inventory WHERE category <> 'VIP'");
  }
});

test('money received with an agent ticket is saved as the payment of the agent', { skip }, async () => {
  for (const table of ['agent_payments', 'agent_books', 'agents', 'agent_leaders']) await database().query('DELETE FROM ??', [table]);
  for (const day of [1, 2]) await database().query("INSERT INTO match_day_inventory VALUES (?, 'Gallery', 9, 0, NULL, FALSE)", [day]);
  try {
    assert.ok('ok' in await changeAgents(1, { action: 'load', text: 'Lead,Seller,,1000,7,91,105\nLead,Other,,1000,8,106,120' }));
    const [book, otherBook] = (await readAgents()).books;
    const buyer = guest({ policyVersion: 'staff-sale', expectedPricePaise: 100000, expectedDates: dates });
    const issue = (coupons: number[], payment: ManualPayment, bookId = book.id) => sellFromCoupons(1, { id: randomUUID(), bookId, coupons }, buyer, payment);
    const paid = async () => (await readAgents()).payments.map(({ amountPaise, note, booking }) => [amountPaise, note, booking]);

    const cash = await issue([91, 92], received(200000));
    const byUpi = await issue([93], upi('412345678901', 100000));
    assert.deepEqual([cash.status, byUpi.status], [201, 201]);
    assert.deepEqual(await paid(), [[200000, 'Cash', cash.reference], [100000, 'UPI 412345678901', byUpi.reference]]);
    // A wrong amount or a used UPI reference leaves nothing behind.
    assert.equal((await issue([94], received(50000))).error, 'The amount received must be exactly ₹1000.');
    assert.match((await issue([110], upi('412345678901', 100000), otherBook.id)).error!, /already used/);
    assert.deepEqual([(await readAgents()).books[0].sold, (await paid()).length], [[91, 92, 93], 2]);
    const totals = async () => (await salesByStaff()).map(({ cashPaise, upiPaise, agentPaise }) => [cashPaise, upiPaise, agentPaise])[0];
    assert.deepEqual(await totals(), [200000, 100000, 0]);

    // A ticket always has its money, so that payment stays until the booking is cancelled.
    const own = (await readAgents()).payments.find(({ booking }) => booking === cash.reference)!;
    assert.deepEqual(await changeAgents(1, { action: 'removePayment', id: own.id }), { error: 'This money belongs to a QR ticket. Cancel that booking instead.' });
    assert.deepEqual(await totals(), [200000, 100000, 0]);

    // The agent pays for another buyer in the same UPI transfer. A direct sale and another agent cannot use that number, even after the first booking is cancelled.
    const second = await issue([94], upi('412345678901', 100000));
    assert.equal(second.status, 201);
    assert.equal((await cancelSale(1, byUpi.reference!, 'Wrong buyer')).status, 200);
    assert.deepEqual([await paid(), (await readAgents()).books[0].sold], [[[200000, 'Cash', cash.reference], [100000, 'UPI 412345678901', second.reference]], [91, 92, 94]]);
    assert.match((await issue([110], upi('412345678901', 100000), otherBook.id)).error!, new RegExp('already used for booking ' + second.reference));
    assert.match((await sellTickets(1, daily(), guest(), upi('412345678901'))).error!, /already used/);
    assert.equal((await issue([93], upi('412345678901', 100000))).status, 201);
    // Once none of these bookings is left, the number is free again.
    for (const { booking } of (await readAgents()).payments.filter(({ note }) => note.startsWith('UPI'))) assert.equal((await cancelSale(1, booking!, 'Wrong buyer')).status, 200);
    assert.equal((await issue([110], upi('412345678901', 100000), otherBook.id)).status, 201);
  } finally { await database().query("DELETE FROM match_day_inventory WHERE category <> 'VIP'"); }
});

test('with daily tickets off, only season tickets can be sold and days need no price', { skip }, async () => {
  const call = async (route: typeof dailySwitch, method: string, body?: object, staff = 1) => await route(new Request('http://localhost:3000/api/admin/inventory?event=1', {
    method, headers: { origin: 'http://localhost:3000', cookie: 'courtside_staff=' + await createSession(staff) }, ...(body ? { body: JSON.stringify(body) } : {}),
  }));
  const day = { type: 'daily', category: 'Chair', date: dates[0], capacity: 5, printedReserved: 0 };
  try {
    assert.deepEqual([(await readCatalog())!.dailyTickets, (await readCatalog())!.days[0].availability.VIP.status], [true, 'Available']);
    assert.deepEqual([(await call(dailySwitch, 'PATCH', { dailyTickets: false }, 2)).status, (await call(dailySwitch, 'PATCH', { dailyTickets: 'no' })).status], [403, 400]);
    assert.equal((await call(dailySwitch, 'PATCH', { dailyTickets: false })).status, 200);
    const catalog = (await readCatalog())!;
    assert.deepEqual([catalog.dailyTickets, catalog.days.map(({ availability }) => availability.VIP.status), catalog.season.VIP.status], [false, ['Sales Closed', 'Sales Closed'], 'Available']);
    assert.equal((await (await call(inventoryList, 'GET')).json()).dailyTickets, false);
    const refused = await createHold(daily(), guest());
    assert.ok('error' in refused && refused.error === 'Daily tickets are not on sale. Choose a season ticket.');
    assert.match((await sellTickets(1, daily(), guest(), received(50000))).error!, /not on sale/);
    const season: HoldRequest = { id: randomUUID(), type: 'season', category: 'VIP', date: null, quantity: 1 };
    assert.equal((await createHold(season, guest({ expectedPricePaise: 80000, expectedDates: dates }))).status, 201);

    // Seats alone are enough, but a day cannot be put on sale without a price.
    assert.deepEqual([(await call(inventoryRoute, 'PUT', { ...day, pricePaise: null, salesOpen: false })).status, (await call(inventoryRoute, 'PUT', { ...day, pricePaise: null, salesOpen: true })).status,
      (await call(inventoryRoute, 'PUT', { type: 'season', category: 'Chair', pricePaise: null, salesOpen: false })).status], [200, 400, 400]);
    assert.equal((await call(dailySwitch, 'PATCH', { dailyTickets: true })).status, 200);
    assert.deepEqual([(await readCatalog())!.days[0].availability.VIP.status, (await readCatalog())!.days[0].availability.Chair.status], ['Available', 'Sales Closed']);
  } finally {
    await database().query('UPDATE tournaments SET daily_tickets = TRUE');
    await database().query("DELETE FROM match_day_inventory WHERE category <> 'VIP'");
  }
});

test('a buyer saved on a coupon lets another person issue its ticket without typing', { skip }, async () => {
  for (const table of ['agent_payments', 'agent_books', 'agents', 'agent_leaders']) await database().query('DELETE FROM ??', [table]);
  for (const day of [1, 2]) await database().query("INSERT INTO match_day_inventory VALUES (?, 'Gallery', 9, 0, NULL, FALSE)", [day]);
  try {
    assert.ok('ok' in await changeAgents(1, { action: 'load', text: 'Lead,Seller,,1000,7,91,105' }));
    const [{ id: bookId }] = (await readAgents()).books;
    const save = (change: object) => changeAgents(1, { action: 'sold', bookId, added: [], removed: [], ...change });
    const now = async () => { const [{ sold, buyers }] = (await readAgents()).books; return [sold, buyers]; };
    const anu = { name: 'Anu K', mobile: '+919876543210' };

    // A saved buyer makes the coupon sold. A half-filled one is refused, and saves nothing else either.
    assert.ok('ok' in await save({ added: [92], buyers: [{ coupon: 93, name: ' Anu   K ', mobile: '98765 43210' }] }));
    assert.deepEqual(await now(), [[92, 93], { 93: anu }]);
    assert.deepEqual(await save({ added: [95], buyers: [{ coupon: 94, name: 'Binu', mobile: '' }] }), { error: 'Coupon 94: enter a valid 10-digit mobile number.' });
    assert.deepEqual(await save({ buyers: [{ coupon: 94, name: '', mobile: '9876543210' }] }), { error: "Coupon 94: enter the buyer's name." });
    assert.deepEqual(await save({ buyers: [{ coupon: 106, name: 'Binu', mobile: '9876543210' }] }), { error: 'Coupon 106 is not in this book.' });
    assert.deepEqual(await save({ removed: [93] }), { error: "Coupon 93 has a buyer's name. Clear the name first." });
    assert.deepEqual(await now(), [[92, 93], { 93: anu }]);
    // Another admin's older page leaves the name alone, and clearing the name keeps the coupon sold unless it is unticked too.
    assert.ok('ok' in await save({ added: [93] }));
    assert.ok('ok' in await save({ removed: [92], buyers: [{ coupon: 92, name: '', mobile: '' }] }));
    assert.deepEqual(await now(), [[93], { 93: anu }]);

    // The issuer gets the saved buyer and sends it back unchanged. Without confirmed cash or UPI there is no ticket.
    const { insertId } = (await database().query("INSERT INTO staff (email, password_hash, role) VALUES ('click-issuer@example.test', 'x', 'ISSUER')"))[0] as { insertId: number };
    const headers = { origin: 'http://localhost:3000', cookie: 'courtside_staff=' + await createSession(insertId) };
    const { agents: [{ books: [book] }] } = await (await salesRoute(new Request('http://localhost:3000/api/admin/sales?agents', { headers }))).json();
    assert.deepEqual(book.buyers, { 93: anu });
    const click = async (payment?: object) => await sellRoute(new Request('http://localhost:3000/api/admin/sales', { method: 'POST', headers, body: JSON.stringify({
      id: randomUUID(), bookId, coupons: [93], payment, guest: { ...book.buyers[93], email: '', expectedPricePaise: 100000, expectedDates: dates },
    }) }));
    for (const payment of [undefined, { method: 'agent', amountPaise: 100000 }, { method: 'bank', reference: 'ABCDEF123', amountPaise: 100000 }]) {
      const refused = await click(payment);
      assert.deepEqual([refused.status, await refused.json()], [400, { error: 'Confirm the payment first. Choose Cash or UPI.' }]);
    }
    assert.equal((await click({ method: 'upi', reference: '', amountPaise: 100000 })).status, 400);
    const issued = await click({ method: 'cash', amountPaise: 100000 });
    assert.equal(issued.status, 201);
    const { reference } = await issued.json();
    const booking = (await readOfficeBooking(reference))!;
    assert.deepEqual([booking.name, booking.mobile, booking.agent, booking.payments[0].method], [anu.name, anu.mobile, 'Seller: coupon 93', 'cash']);
    assert.deepEqual((await readAgents()).payments.map(({ amountPaise }) => amountPaise), [100000]);
    assert.deepEqual(await now(), [[93], { 93: anu }]);
    assert.deepEqual(await save({ buyers: [{ coupon: 93, name: 'Someone Else', mobile: '9876543211' }] }), { error: 'Coupon 93 has a QR ticket. Cancel that booking first.' });

    // The history has no names or numbers. Cancelling takes the buyer off the coupon.
    const [history] = await database().query("SELECT CAST(details AS CHAR) AS details FROM audit_log WHERE action = 'agents_sold'") as unknown as [{ details: string }[]];
    assert.ok(history.length && !history.some(({ details }) => /Anu|98765/.test(details)));
    assert.equal((await cancelSale(1, reference, 'Wrong buyer')).status, 200);
    assert.deepEqual(await now(), [[], {}]);
  } finally { await database().query("DELETE FROM match_day_inventory WHERE category <> 'VIP'"); }
});

test('QR tickets can be found and printed for one agent, matched with the coupon numbers', { skip }, async () => {
  for (const table of ['agent_payments', 'agent_books', 'agents', 'agent_leaders']) await database().query('DELETE FROM ??', [table]);
  for (const day of [1, 2]) await database().query("INSERT INTO match_day_inventory VALUES (?, 'Gallery', 9, 0, NULL, FALSE)", [day]);
  try {
    assert.ok('ok' in await changeAgents(1, { action: 'load', text: 'Lead,Seller,,1000,7,91,105\nLead,Other,,1000,8,106,120' }));
    const { agents: [seller, other], books } = await readAgents();
    const give = async (bookId: number, coupons: number[]) => (await sellFromCoupons(1, { id: randomUUID(), bookId, coupons }, guest({ policyVersion: 'staff-sale', expectedPricePaise: 100000, expectedDates: dates }), received(coupons.length * 100000))).reference!;
    const ofOther = await give(books[1].id, [110]);
    const ofSeller = await give(books[0].id, [97, 93]);
    const [plain] = await issue(...season());

    // The issue page and the Agents page can open the booking of a coupon.
    assert.deepEqual((await readAgents()).books.map(({ bookings }) => bookings), [{ 93: ofSeller, 97: ofSeller }, { 110: ofOther }]);
    assert.deepEqual((await couponAgents())[0].books[0].bookings, { 93: ofSeller, 97: ofSeller });

    // Every ticket shows its own coupon in the app: for the office, the gate and the buyer. The ticket itself does not.
    const coupons = ['93 (₹1,000)', '97 (₹1,000)'];
    assert.deepEqual((await readOfficeBooking(ofSeller))!.tickets.map(({ coupon }) => coupon), coupons);
    const set = (await readTickets((await ticketLink(1, ofSeller)).link!.split('/').pop()!))!;
    assert.deepEqual(set.tickets.map(({ coupon }) => coupon), coupons);
    assert.deepEqual([(await scan(set.tickets[1].qr)).coupon, (await scan(plain.qr)).coupon], [coupons[1], null]);
    const drawn = ticketTexts(set, 1, { width: (value: string, _: unknown, size: number) => value.length * size * 0.6, readable: (text: string) => text }).map(({ value }) => value).join(' ');
    assert.ok(drawn.includes('8043') && !/coupon|\b97\b/i.test(drawn), drawn);

    const list = async (agent: number | null) => (await listPrintable({ date: null, category: null, agent })).map((ticket) => [ticket.serial, ticket.coupon, ticket.agent]);
    assert.deepEqual(await list(seller.id), [[8042, 93, 'Seller'], [8043, 97, 'Seller']]);
    assert.deepEqual(await list(null), [[8041, 110, 'Other'], [8042, 93, 'Seller'], [8043, 97, 'Seller'], [plain.serial, null, null]]);
    const get = async (query: string) => printRoute(new Request('http://localhost:3000/api?perPage=4&' + query, { headers: { cookie: 'courtside_staff=' + await createSession(1) } }));
    assert.deepEqual([(await get('agent=x')).status, (await get('agent=999999')).status], [400, 409]);
    const { count, first, last } = JSON.parse((await get('agent=' + seller.id)).headers.get('x-tickets')!);
    assert.deepEqual([count, first, last], [2, 8042, 8043]);

    // The Bookings page and its download show one agent, also together with a search.
    const bookings = async (agent: number | null, search = '', filter: 'all' | 'problems' = 'all') => (await findBookings(search, filter, false, agent)).bookings.map(({ reference, agent: from }) => [reference, from]);
    assert.deepEqual(await bookings(seller.id), [[ofSeller, 'Seller: coupon 93, 97']]);
    assert.deepEqual([(await bookings(null)).length, await bookings(seller.id, ofOther), await bookings(other.id, ofOther), await bookings(seller.id, '', 'problems')], [3, [], [[ofOther, 'Other: coupon 110']], []]);
    assert.equal((await readOfficeBooking(ofSeller))!.agent, 'Seller: coupon 93, 97');
    const search = async (agent: unknown) => searchRoute(await asStaff(1, { search: '', agent }));
    assert.deepEqual([(await search('1')).status, (await search(-1)).status, (await (await search(other.id)).json()).bookings.length], [400, 400, 1]);
    const file = async (query: string) => exportRoute(new Request('http://localhost:3000/api?' + query, { headers: { cookie: 'courtside_staff=' + await createSession(1) } }));
    const lines = async (query: string) => (await (await file(query)).text()).trim().split('\r\n').length - 1;
    assert.deepEqual([(await file('agent=x')).status, await lines('agent=' + seller.id), await lines('')], [400, 1, 3]);

    // The ticket list has one line per ticket with its buyer, coupon and agent, also when the ticket is blocked. Only admins can open it.
    await setTicketBlocked(1, ofSeller, 2, true, 'Lost ticket');
    const listed = (await ticketList(seller.id)).map(({ serial, name, mobile, coupon, label, agent, blocked, days, entered }) => [serial, name, mobile, coupon, label, agent, blocked, days, entered]);
    assert.deepEqual(listed, [[8042, 'Test Guest', '+910000000000', coupons[0], '8042', 'Seller', false, dates, []], [8043, 'Test Guest', '+910000000000', coupons[1], '8043', 'Seller', true, dates, [dates[0]]]]);
    const listFile = async (query: string, staff = 1) => ticketListRoute(new Request('http://localhost:3000/api?' + query, { headers: { cookie: 'courtside_staff=' + await createSession(staff) } }));
    const csv = (await (await listFile('csv&agent=' + seller.id)).text()).replace('\ufeff', '').trim().split('\r\n');
    assert.deepEqual([csv.length, csv[2]], [3, '"8043","Test Guest","0000000000","97 (₹1,000)","8043","Seller","Gallery","Blocked"']);
    assert.deepEqual([(await listFile('')).status, (await listFile('agent=x')).status, (await listFile('', 2)).status, (await (await listFile('')).json()).tickets.length], [200, 400, 403, 4]);
    await setTicketBlocked(1, ofSeller, 2, false, 'Found again');

    // A cancelled ticket leaves the print list, and its coupon can get a new one.
    assert.equal((await cancelSale(1, ofOther, 'Wrong buyer')).status, 200);
    assert.deepEqual([await list(other.id), await ticketList(other.id), (await readAgents()).books[1].bookings], [[], [], {}]);
  } finally { await database().query("DELETE FROM match_day_inventory WHERE category <> 'VIP'"); }
});

test('an admin can turn selling by us off, and coupons and website orders still work', { skip }, async () => {
  for (const table of ['agent_payments', 'agent_books', 'agents', 'agent_leaders']) await database().query('DELETE FROM ??', [table]);
  for (const day of [1, 2]) await database().query("INSERT INTO match_day_inventory VALUES (?, 'Gallery', 9, 0, NULL, FALSE)", [day]);
  const turn = async (directSales: boolean, staff = 1) => (await dailySwitch(new Request('http://localhost:3000/api/admin/inventory?event=1', {
    method: 'PATCH', headers: { origin: 'http://localhost:3000', cookie: 'courtside_staff=' + await createSession(staff) }, body: JSON.stringify({ directSales }),
  }))).status;
  const shown = async () => (await (await salesRoute(new Request('http://localhost:3000/api/admin/sales?agents', { headers: { cookie: 'courtside_staff=' + await createSession(1) } }))).json()).directSales;
  try {
    assert.ok('ok' in await changeAgents(1, { action: 'load', text: 'Lead,Seller,,1000,7,91,105' }));
    const [book] = (await readAgents()).books, before = daily(), left = await vipLeft();
    assert.equal((await sellTickets(1, before, guest(), received(50000))).status, 201);
    assert.deepEqual([await shown(), await turn(false, 2), await turn(false), await shown()], [true, 403, 200, false]);

    // Nothing is sold or kept, but a repeated request for a sale made earlier still gets its answer.
    assert.equal((await sellTickets(1, daily(), guest(), received(50000))).error, 'Selling by us is off. An admin can turn it on in Tournament setup.');
    assert.equal((await sellTickets(1, before, guest(), received(50000))).status, 200);
    assert.deepEqual(await vipLeft(), [left[0]! - 1, left[1]]);
    assert.equal((await sellFromCoupons(1, { id: randomUUID(), bookId: book.id, coupons: [91] }, guest({ policyVersion: 'staff-sale', expectedPricePaise: 100000, expectedDates: dates }), received(100000))).status, 201);
    await whatsappMode();
    const { reference } = await reserve(daily());
    assert.equal((await issueOrder(1, reference!, upi('412345678902'))).status, 200);
    assert.deepEqual([await turn(true), (await sellTickets(1, daily(), guest(), received(50000))).status], [200, 201]);
  } finally {
    await database().query('UPDATE tournaments SET direct_sales = TRUE');
    await database().query("DELETE FROM match_day_inventory WHERE category <> 'VIP'");
  }
});

test('ticket numbers are a secret code and a 3-digit ending, and the gate list has the rule for them', { skip }, async () => {
  const save = async (over: object = {}, staff = 1) => (await numbersChange(new Request('http://localhost:3000/api/admin/ticket-numbers?event=1', {
    method: 'PUT', headers: { origin: 'http://localhost:3000', cookie: 'courtside_staff=' + await createSession(staff) }, body: JSON.stringify({ code: '12ab3c', first: 136, last: 141, ...over }),
  }))).status;
  try {
    const [old] = await issue(daily());
    assert.deepEqual([await save({}, 2), await save({ last: 1000 }), await save()], [403, 400, 200]);
    assert.equal((await numbersRoute(new Request('http://localhost:3000/api', { headers: { cookie: 'courtside_staff=' + await createSession(2) } }))).status, 403);
    assert.deepEqual(await readTicketNumbers('live'), { code: '12AB3C', first: 136, last: 141, next: 136, given: 0 });

    const [one, two] = await issue(daily(2));
    const [three] = await issue(...season());
    const [other] = await issue({ ...daily(), type: 'daily', date: dates[1] }, guest({ expectedDates: [dates[1]] }));
    assert.deepEqual([old, one, two, three, other].map(({ label }) => label), ['8041', '12AB3C136', '12AB3C137', '12AB3C138', '12AB3C139']);
    const scanned = await scan(three.qr);
    assert.deepEqual([scanned.result, scanned.label], ['ALLOWED', '12AB3C138']);
    assert.equal((await scan(old.qr)).label, '8041');
    for (const text of ['137', '12ab3c137']) {
      const found = (await findBookings(text, 'all')).bookings;
      assert.deepEqual([found.length, (await readOfficeBooking(found[0].reference))!.tickets.map(({ label }) => label)], [1, ['12AB3C136', '12AB3C137']], text);
    }

    // The rule names only numbers that were really given, without the blocked one and the one for another day.
    await database().query("UPDATE tickets SET status = 'BLOCKED' WHERE serial = 137");
    const list = await gateList(1, dates[0]);
    assert.deepEqual(list.ranges, [{ code: '12AB3C', first: 136, last: 139, stopped: '137, 139' }, { code: '', first: 8041, last: 8041, stopped: '' }]);
    assert.ok(gateListCsv(list).includes('"12AB3C136"'));
    const print = await printRoute(new Request('http://localhost:3000/api?perPage=4&from=12AB3C136&to=138', { headers: { cookie: 'courtside_staff=' + await createSession(1) } }));
    assert.deepEqual(JSON.parse(print.headers.get('x-tickets')!), { count: 2, first: 136, last: 138, missing: '' });

    // Given numbers are never given twice, and the code can still change for new tickets.
    assert.deepEqual([await save({ first: 200, last: 300 }), await save({ last: 138 }), await save({ code: 'NEWX' })], [409, 409, 200]);
    assert.equal((await issue(daily()))[0].label, 'NEWX140');

    // At the last number a sale is refused completely, until an admin adds more.
    const left = await vipLeft();
    const refused = await sellTickets(1, daily(2), guest(), received(100000));
    assert.deepEqual([refused.status, refused.error], [409, 'All ticket numbers up to 141 are used. An admin can raise the last number in Tournament setup.']);
    assert.deepEqual([await vipLeft(), (await readTicketNumbers('live'))!.next], [left, 141]);
    assert.equal(await save({ code: 'NEWX', last: 142 }), 200);
    assert.equal((await sellTickets(1, daily(2), guest(), received(100000))).status, 201);
  } finally {
    await database().query("UPDATE tournaments SET serial_code = '', serial_start = 8041, serial_last = NULL WHERE id = 1");
  }
});

// Free passes from the committee. The guest seats go back to 50 and 50 before every test that changes them.
const guestSeats = (gallery: number, chair: number) => database().query('UPDATE tournaments SET guest_gallery = ?, guest_chair = ? WHERE id = 1', [gallery, chair]);
const giveRoute = async (staffId: number, body: object) => await passGive(await asStaff(staffId, { id: randomUUID(), pass: 'ELITE', gate: 'Chair', quantity: 1, name: 'Guest of honour', mobile: '9876500001', ...body }));
async function givePass(pass: Pass, quantity = 1, over: object = {}) {
  const response = await giveRoute(1, { pass, quantity, ...over }), { reference, error } = await response.json();
  assert.equal(response.status, 201, error);
  const token = (await ticketLink(1, reference)).link!.split('/').pop()!;
  return { reference: reference as string, token, set: (await readTickets(token))!, tickets: (await readTickets(token))!.tickets };
}

test('only admins give free passes, with their own numbers and never past the guest seats', { skip }, async () => {
  const issuer = await issuerAccount();
  for (const staff of [2, issuer]) {
    assert.equal((await giveRoute(staff, {})).status, 403);
    assert.equal((await passList(await asStaff(staff))).status, 403);
    assert.equal((await passSeats(await asStaff(staff, { gallery: 20, chair: 20 }))).status, 403);
  }
  assert.equal((await passGive(await asStaff(1, {}, 'https://other.test'))).status, 403);
  for (const bad of [{ pass: 'GOLD' }, { pass: null }, { gate: 'Gallery' }, { gate: 'VIP' }, { pass: 'VIP', gate: 'VIP' }, { pass: 'VIP', gate: null }, { quantity: 0 }, { quantity: 21 }, { quantity: 1.5 }, { quantity: '2' }, { name: ' ' }, { mobile: '12' }, { id: 'x' }, { email: 'x' }]) {
    assert.equal((await giveRoute(1, bad)).status, 400, JSON.stringify(bad));
  }
  assert.equal((await (await giveRoute(1, { gate: 'Gallery' })).json()).error, 'ELITE PASS is for the Chair gate.');
  assert.deepEqual(await readPasses(), { seats: { Gallery: 50, Chair: 50 }, taken: { Gallery: 0, Chair: 0 }, given: [] });
  try {
    await guestSeats(4, 5);
    const [sold] = await issue(...season()), before = await vipLeft();
    const elite = await givePass('ELITE', 2), gallery = await givePass('VIP', 3, { gate: 'Gallery' });
    assert.deepEqual([...elite.tickets, ...gallery.tickets].map(({ serial }) => serial), [2001, 2002, 2003, 2004, 2005]);
    assert.deepEqual(await vipLeft(), before);
    const [next] = await issue(...season());
    assert.deepEqual([sold.serial, next.serial], [8041, 8042]);

    // A lost reply repeats the request, and admins can press the button together.
    const id = randomUUID(), again = await Promise.all([giveRoute(1, { id }), giveRoute(1, { id }), giveRoute(1, { id })]);
    assert.deepEqual(again.map(({ status }) => status).sort(), [200, 200, 201]);
    assert.equal(new Set(await Promise.all(again.map(async (response) => (await response.json()).reference))).size, 1);
    const rush = await Promise.all(Array.from({ length: 5 }, (_, n) => giveRoute(1, { pass: n % 2 ? 'VIP' : 'ELITE' })));
    assert.deepEqual(rush.map(({ status }) => status).sort(), [201, 201, 409, 409, 409]);
    assert.equal((await rush.find(({ status }) => status === 409)!.json()).error, 'All Chair guest seats are given.');
    // A full Chair does not stop Gallery, and the other way around.
    assert.equal((await (await giveRoute(1, { pass: 'VIP', gate: 'Gallery', quantity: 2 })).json()).error, 'Only 1 Gallery guest seat is left.');
    assert.equal((await givePass('VIP', 1, { gate: 'Gallery' })).tickets[0].serial, 2009);
    const office = await readPasses(), first = office.given.at(-1)!;
    assert.deepEqual([office.taken, office.given.length], [{ Gallery: 4, Chair: 5 }, 9]);
    assert.deepEqual([first.serial, first.pass, first.gate, first.staff, first.mobile, first.used], [2001, 'ELITE', 'Chair', 'a@example.test', '+919876500001', []]);

    // A used id of a sold ticket is never answered with that ticket.
    const [[{ hold_id: soldHold }]] = await database().query<any[]>('SELECT hold_id FROM tickets WHERE serial = 8041');
    assert.equal((await giveRoute(1, { id: soldHold })).status, 409);

    // Cancelling gives the seat back. The number is not used again.
    assert.equal((await cancelSale(1, gallery.reference, 'Not coming')).status, 200);
    assert.deepEqual([(await readPasses()).taken, (await scan(gallery.tickets[0].qr)).result], [{ Gallery: 1, Chair: 5 }, 'BLOCKED']);
    assert.equal((await givePass('VIP', 1, { gate: 'Gallery' })).tickets[0].serial, 2010);
    assert.deepEqual(await salesByStaff(), []);
  } finally { await guestSeats(50, 50); }
});

test('passes are free, but nothing else can be', { skip }, async () => {
  const { reference } = await givePass('VIP', 2);
  const [[row]] = await database().query<any[]>('SELECT b.*, ch.unit_price_paise, ch.pass, ch.category, ch.ticket_type FROM bookings AS b JOIN checkout_holds AS ch ON ch.id = b.hold_id WHERE reference = ?', [reference]);
  assert.deepEqual([Number(row.amount_paise), row.unit_price_paise, row.status, row.channel, row.pass, row.category, row.ticket_type], [0, 0, 'PAID', 'OFFICE', 'VIP', 'Chair', 'season']);
  const order = await reserve(daily(1));
  await assert.rejects(database().query('UPDATE bookings SET amount_paise = 0 WHERE hold_id = ?', [order.id]), /bookings_priced/);
  for (const change of ["pass = 'ELITE'", "pass = 'VIP'"]) await assert.rejects(database().query(`UPDATE checkout_holds SET ${change} WHERE id = ?`, [order.id]), /holds_pass/);
  await assert.rejects(database().query("UPDATE checkout_holds SET pass = 'ELITE', category = 'Gallery' WHERE pass = 'VIP'"), /holds_pass/);
  assert.equal((await sellRoute(await asStaff(1, { id: randomUUID(), type: 'season', category: 'VIP', quantity: 1, date: null, pass: 'VIP', payment: { method: 'cash', amountPaise: 0 }, guest: { name: 'A', mobile: '9876500001', email: '', expectedPricePaise: 0, expectedDates: dates } }))).status, 400);
  const [[ordinary]] = await database().query<any[]>('SELECT pass FROM checkout_holds WHERE id = ?', [order.id]);
  assert.equal(ordinary.pass, null);
  const csv = await exportBookings(1);
  assert.ok(csv.includes('"COMPLIMENTARY PASS"') && csv.includes('"0.00"'));
});

test('an ELITE PASS enters once every match day, a COMPLIMENTARY PASS once in the whole tournament', { skip }, async () => {
  const { tickets: [elite] } = await givePass('ELITE'), { tickets: [first, later, race] } = await givePass('VIP', 3);
  const days = async (qr: string, ...list: string[]) => { const results = []; for (const date of list) results.push((await scan(qr, { date })).result); return results; };
  assert.deepEqual(await days(elite.qr, dates[0], dates[0], dates[1], dates[1], '2099-01-04'), ['ALLOWED', 'ALREADY_USED', 'ALLOWED', 'ALREADY_USED', 'EXPIRED']);
  assert.deepEqual(await days(first.qr, '2099-01-01', dates[0], dates[0], dates[1], '2099-01-04'), ['WRONG_DAY', 'ALLOWED', 'ALREADY_USED', 'ALREADY_USED', 'ALREADY_USED']);

  // Missing the first day costs nothing, and the wrong gate never uses the pass.
  const wrong = await scan(later.qr, { date: dates[1], gate: ['Gallery'] });
  assert.deepEqual([wrong.result, wrong.category], ['WRONG_GATE', 'Chair']);
  const entered = await scan(later.qr, { date: dates[1], gate: ['Chair'] });
  assert.deepEqual([entered.result, entered.pass, entered.category, entered.label, entered.name], ['ALLOWED', 'VIP', 'Chair', '2003', 'Guest of honour']);
  const { tickets: [inGallery] } = await givePass('VIP', 1, { gate: 'Gallery' });
  assert.deepEqual([(await scan(inGallery.qr, { gate: ['Chair'] })).result, (await scan(inGallery.qr, { gate: ['Gallery'] })).result, (await scan(inGallery.qr, { gate: ['Chair'] })).result], ['WRONG_GATE', 'ALLOWED', 'ALREADY_USED']);
  assert.equal((await scan(elite.qr, { date: dates[0], gate: ['Gallery'] })).result, 'ALREADY_USED');
  assert.equal((await scan(later.qr, { date: dates[1] })).result, 'ALREADY_USED');

  const requestId = randomUUID();
  assert.deepEqual([(await scan(race.qr, { requestId })).result, (await scan(race.qr, { requestId })).result], ['ALLOWED', 'ALLOWED']);
  const { tickets: [rush] } = await givePass('VIP');
  const results = await Promise.all(Array.from({ length: 6 }, () => scan(rush.qr)));
  assert.equal(results.filter(({ result }) => result === 'ALLOWED').length, 1);

  // A sold season ticket answers exactly as before, without a word about passes.
  const [sold] = await issue(...season()), scanned = await scan(sold.qr);
  assert.deepEqual(['pass' in scanned, scanned.result, await days(sold.qr, dates[0], dates[1], dates[1])], [false, 'ALLOWED', ['ALREADY_USED', 'ALLOWED', 'ALREADY_USED']]);
  assert.deepEqual((await readPasses()).given.find(({ serial }) => serial === elite.serial)!.used, dates);
});

test('the paper lists follow the same rules for passes', { skip }, async () => {
  const [sold] = await issue(...season());
  const { tickets: [elite] } = await givePass('ELITE'), { tickets: [vip, free] } = await givePass('VIP', 2);
  assert.equal((await scan(vip.qr)).result, 'ALLOWED');
  assert.equal((await scan(elite.qr)).result, 'ALLOWED');
  const list = await gateList(1, dates[1]);
  assert.deepEqual(list.rows.map(({ serial, pass, enteredAt }) => [serial, pass, Boolean(enteredAt)]), [[elite.serial, 'ELITE', false], [vip.serial, 'VIP', true], [free.serial, 'VIP', false], [sold.serial, null, false]]);
  assert.deepEqual(list.ranges, [{ code: '', first: 8041, last: 8041, stopped: '' }, { code: '', first: 2001, last: 2003, stopped: '2002', passes: true }]);
  assert.ok(gateListCsv(list).includes('"ELITE PASS"'));

  const save = (date: string, ...serials: number[]) => onClock(date, () => savePaperEntries(1, date, serials));
  assert.deepEqual(await save(dates[1], elite.serial, vip.serial, free.serial), { saved: [elite.serial, free.serial], already: [vip.serial], refused: [] });
  assert.equal((await scan(free.qr, { date: dates[1] })).result, 'ALREADY_USED');
  const listed = (await ticketList()).map(({ serial, pass, entered }) => [serial, pass, entered]);
  assert.deepEqual(listed, [[elite.serial, 'ELITE', dates], [vip.serial, 'VIP', [dates[0]]], [free.serial, 'VIP', [dates[1]]], [sold.serial, null, []]]);
  const printed = await printTickets(1, { perPage: 4, date: null, category: 'Chair', from: 2001, to: 2999, serials: null });
  assert.ok('pdf' in printed && printed.count === 3);
  assert.equal((await findBookings('2002', 'all')).bookings[0].pass, 'VIP');
});

test('a ticket or pass issued after the gate closed still works the same night', { skip }, async () => withDayChanges(async () => {
  for (const table of ['agent_payments', 'agent_books', 'agents', 'agent_leaders']) await database().query('DELETE FROM ??', [table]);
  // The first match day is today, and its gate closed already.
  const today = localDate(new Date(), 'Asia/Kolkata'), open = [today, dates[1]];
  await database().query("UPDATE match_days SET local_date = ?, previous_date = ?, gate_close = '00:00:00' WHERE id = 1", [today, dates[0]]);
  for (const day of [1, 2]) await database().query("INSERT INTO match_day_inventory VALUES (?, 'Gallery', 6, 0, NULL, FALSE)", [day]);
  try {
    // The issuing page sends back the match days it was shown, so both sides must follow the same rule.
    const expectedDates = (await readCatalog())!.days.map(({ date }) => date);
    assert.deepEqual(expectedDates, open);
    assert.ok('ok' in await changeAgents(1, { action: 'load', text: 'Lead,Seller,,1000,7,91,105' }));
    const [book] = (await readAgents()).books;
    const coupon = await sellFromCoupons(1, { id: randomUUID(), bookId: book.id, coupons: [91] },
      guest({ policyVersion: 'staff-sale', expectedPricePaise: 100000, expectedDates }), received(100000));
    assert.equal(coupon.status, 201, coupon.error);
    const direct = await sell(1, { ...daily(), type: 'season', date: null }, received(80000), guest({ expectedPricePaise: 80000, expectedDates }));
    for (const reference of [coupon.reference!, direct, (await givePass('ELITE')).reference, (await givePass('VIP')).reference]) {
      const set = (await readTickets((await ticketLink(1, reference)).link!.split('/').pop()!))!;
      assert.deepEqual(set.booking.dates, open);
      assert.equal((await scan(set.tickets[0].qr, { date: today })).result, 'ALLOWED');
    }
  } finally {
    await database().query("DELETE FROM match_day_inventory WHERE category <> 'VIP'");
  }
}));

test('at the gate a match day ends at midnight in India', { skip }, async () => {
  const [sold] = await issue(...season()), results = [];
  // 11:59 PM on the first day, 12:01 AM on the second, and the evening of the second.
  for (const date of [dates[0] + 'T18:29:00Z', dates[0] + 'T18:31:00Z', dates[1] + 'T12:00:00Z']) results.push((await scan(sold.qr, { date })).result);
  assert.deepEqual([results, (await admissions()).map((row) => row.match_day_id).sort()], [['ALLOWED', 'ALLOWED', 'ALREADY_USED'], [1, 2]]);
});

test('the scanned list counts who was let in at each gate on one match day', { skip }, async () => withDayChanges(async () => {
  const get = async (query = '', today = dates[0], staff = 1) => {
    const headers = { cookie: 'courtside_staff=' + await createSession(staff) };
    return await onClock(today, () => scannedRoute(new Request('http://localhost:3000/api' + query, { headers })));
  };
  const read = async (query?: string, today?: string) => {
    const { date, counts, entries } = await (await get(query, today)).json();
    return { date, entries, counts: counts.map(({ gate, entered, tickets }: any) => `${gate} ${entered}/${tickets}`).join(' ') };
  };
  const [used, idle, blocked] = await issue(daily(3), guest({ name: '=Cmd' }));
  const [pass] = await issue(...season());
  const { tickets: [elite] } = await givePass('ELITE'), { tickets: [walked, paper] } = await givePass('VIP', 2, { gate: 'Gallery' });
  const before = await read();
  assert.deepEqual([before.date, before.entries, before.counts], [dates[0], [], 'Gallery 0/2 Chair 0/1 VIP 0/4']);

  // A refused scan is not an entry, and a ticket that is scanned again counts once.
  assert.equal((await scan(walked.qr, { gate: ['Chair'] })).result, 'WRONG_GATE');
  for (const ticket of [used, blocked, pass, elite, walked]) assert.equal((await scan(ticket.qr)).result, 'ALLOWED');
  for (const ticket of [used, pass, elite, walked]) assert.equal((await scan(ticket.qr)).result, 'ALREADY_USED');
  await onClock(dates[0], () => savePaperEntries(1, dates[0], [paper.serial]));
  // Blocking a ticket later does not undo its entry.
  await database().query("UPDATE tickets SET status = 'BLOCKED' WHERE serial = ?", [blocked.serial]);
  const first = await read();
  assert.equal(first.counts, 'Gallery 2/2 Chair 1/1 VIP 3/4');
  assert.deepEqual(first.entries.map(({ label, gate, ticket, method, staff }: any) => [label, gate, ticket, method, staff]), [
    [paper.label, 'Gallery', 'COMPLIMENTARY PASS', 'PAPER', 'a@example.test'], [walked.label, 'Gallery', 'COMPLIMENTARY PASS', 'QR', 'b@example.test'],
    [elite.label, 'Chair', 'ELITE PASS', 'QR', 'b@example.test'], [pass.label, 'VIP', 'Season', 'QR', 'b@example.test'],
    [blocked.label, 'VIP', 'Daily', 'QR', 'b@example.test'], [used.label, 'VIP', 'Daily', 'QR', 'b@example.test'],
  ]);
  assert.ok(!first.entries.some(({ label }: any) => label === idle.label));
  // The scanner page shows the same total.
  assert.equal((await onClock(dates[0], () => gateSummary(2)))!.entries, first.entries.length);

  // On the next day only tickets that can still come are counted, and the first day stays as it was.
  assert.equal((await read('', dates[1])).counts, 'Gallery 0/0 Chair 0/1 VIP 0/1');
  assert.equal((await scan(pass.qr, { date: dates[1] })).result, 'ALLOWED');
  assert.deepEqual([(await read('', dates[1])).counts, (await read('?date=' + dates[0], dates[1])).counts], ['Gallery 0/0 Chair 0/1 VIP 1/1', first.counts]);
  // Without a match today it opens the last match day before today, or the first one before the event.
  assert.deepEqual([(await read('', '2099-02-01')).date, (await read('', '2098-12-01')).date], [dates[1], dates[0]]);

  assert.deepEqual([(await get('', dates[0], 2)).status, (await get('', dates[0], await issuerAccount())).status, (await get('?date=x')).status, (await get('?date=2099-01-04')).status], [403, 403, 400, 400]);
  assert.equal((await scannedRoute(new Request('http://localhost:3000/api'))).status, 401);
  // Only a download leaves a record, because people press Refresh all evening.
  const records = async () => (await history()).filter(({ action }) => action === 'scanned_list_downloaded').length;
  assert.equal(await records(), 0);
  const file = await get('?date=' + dates[0] + '&csv'), lines = (await file.text()).trim().split('\r\n');
  assert.deepEqual([file.headers.get('content-disposition'), lines.length, await records()], ['attachment; filename="scanned-2099-01-02.csv"', 7, 1]);
  assert.match(lines[1], new RegExp(`^"${paper.label}","Guest of honour","Gallery","COMPLIMENTARY PASS","\\d{4}-\\d\\d-\\d\\d \\d\\d:\\d\\d","Paper list","a@example.test"$`));
  assert.ok(lines[6].startsWith(`"${used.label}","'=Cmd","VIP","Daily",`) && lines[6].includes('"QR code"'));

  // After rain, entries that no longer count are gone from the list as well.
  assert.equal((await moveDay(1, dates[0], at('2099-01-09'), 'Rain', true)).status, 200);
  const moved = await read('?date=2099-01-09');
  assert.deepEqual([moved.entries, moved.counts], [[], 'Gallery 0/2 Chair 0/1 VIP 0/3']);
}));

test('a pass says what it is, and never shows a price', { skip }, async () => {
  const drawn = (set: Awaited<ReturnType<typeof givePass>>['set']) => ticketTexts(set, 0, { width: (value: string, _: unknown, size: number) => value.length * size * 0.5, readable: (text: string) => text }).map(({ value }) => value).join(' ');
  const elite = drawn((await givePass('ELITE')).set), vip = drawn((await givePass('VIP', 1, { gate: 'Gallery' })).set);
  assert.match(elite, /ELITE PASS every match day .*Gate Chair .*Complimentary.*One entry on every match day\./);
  assert.match(vip, /Any 1 of 2 match days COMPLIMENTARY PASS any one day .*Gate Gallery .*Complimentary/);
  for (const text of [elite, vip]) assert.ok(!/INR|season pass|refund/.test(text), text);
  const hold = await reserve(...season());
  await simulatePayment(hold.token);
  assert.match(drawn((await readTickets(hold.token))!), /2 match days VIP, season pass .*Paid INR 800\.00.*One entry per match day\. No re-entry\. No cancellation, refund or exchange\./);
});

test('each pass has its own colour, and other tickets keep the normal one', { skip }, async () => {
  const hold = await reserve(...season());
  await simulatePayment(hold.token);
  const sets = [(await givePass('ELITE')).set, (await givePass('VIP')).set, (await readTickets(hold.token))!];
  assert.deepEqual(sets.map(artwork), ['ticket-background-elite', 'ticket-background-vip', 'ticket-background']);
  const colors = sets.map((set) => new Set(ticketTexts(set, 0, { width: (value, _, size) => value.length * size * 0.5, readable: (text) => text }).map(({ color }) => color)));
  assert.deepEqual([...colors[2]], ['#ffffff', '#3a1160', '#66507c', '#4b3561', '#2a0a49']);
  assert.ok(!colors[0].has('#3a1160') && !colors[1].has('#ffffff'));
  // A sheet can hold all of them, and the PDF and the picture both have their artwork.
  const pdf = await ticketSheets(sets.map((set) => ({ set, index: 0 })), 4);
  assert.equal(Buffer.from(pdf.subarray(0, 5)).toString(), '%PDF-');
  for (const set of sets) assert.ok(existsSync(`public/${artwork(set)}.svg`) && (await ticketPdf(set)).length > 50_000);
});

test('a used COMPLIMENTARY PASS works again only when an admin allows it after rain', { skip }, async () => withDayChanges(async () => {
  const { tickets: [used] } = await givePass('VIP'), { tickets: [kept] } = await givePass('VIP');
  assert.equal((await scan(used.qr)).result, 'ALLOWED');
  // Both passes still have the other day, so nothing has to move.
  assert.deepEqual(await cancelDay(1, dates[0], null, 'Rain', true).then(({ status }) => status), 400);
  assert.deepEqual(await cancelDay(1, dates[0], dates[1], 'Rain', true), { status: 200, moved: 0 });
  for (const qr of [used.qr, kept.qr]) assert.deepEqual([(await scan(qr, { date: dates[1] })).result, (await scan(qr, { date: dates[1] })).result], ['ALLOWED', 'ALREADY_USED']);
}));

test('guest seats are counted apart from the seats that are sold', { skip }, async () => {
  const save = async (gallery: unknown, chair: unknown) => { const response = await passSeats(await asStaff(1, { gallery, chair })); return [response.status, (await response.json()).error]; };
  const inventory = async () => (await database().query<any[]>('SELECT * FROM match_day_inventory ORDER BY match_day_id, category'))[0];
  const before = await inventory();
  const chair = (quantity: number, id = randomUUID()): HoldRequest => ({ id, type: 'season', category: 'Chair', date: null, quantity });
  try {
    for (const [gallery, seats] of [[-1, 5], [1.5, 5], ['20', 5], [null, 5], [5, 5001], [5, undefined]]) assert.equal((await save(gallery, seats))[0], 400);
    await givePass('ELITE', 3);
    assert.deepEqual(await save(50, 2), [409, '3 Chair guest seats are already given, so the number cannot be smaller.']);
    assert.deepEqual([await save(0, 3), await save(0, 3), (await readPasses()).seats], [[200, undefined], [200, undefined], { Gallery: 0, Chair: 3 }]);
    assert.equal((await (await giveRoute(1, { pass: 'VIP', gate: 'Gallery' })).json()).error, 'All Gallery guest seats are given.');
    assert.deepEqual(await inventory(), before);

    // Only 2 Chair places are for sale. Guests do not take them, and sold tickets do not take guest seats.
    await database().query("INSERT INTO match_day_inventory VALUES (1, 'Chair', 2, 0, 50000, TRUE), (2, 'Chair', 2, 0, 50000, TRUE)");
    await database().query("INSERT INTO season_products VALUES (1, 'Chair', 80000, TRUE)");
    const left = async () => (await readCatalog())!.season.Chair.remaining;
    assert.equal(await left(), 2);
    await save(0, 10);
    await givePass('VIP', 5);
    assert.equal(await left(), 2);
    await sell(1, chair(2), received(160000), guest({ expectedPricePaise: 80000, expectedDates: dates }));
    assert.equal(await left(), 0);
    assert.equal((await sellTickets(1, chair(1), guest({ expectedPricePaise: 80000, expectedDates: dates }), received(80000))).status, 409);
    assert.equal((await givePass('VIP', 2)).tickets.length, 2);
    assert.equal((await readPasses()).taken.Chair, 10);
  } finally {
    await guestSeats(50, 50);
    await database().query("DELETE FROM match_day_inventory WHERE category = 'Chair'");
    await database().query("DELETE FROM season_products WHERE category = 'Chair'");
  }
});
