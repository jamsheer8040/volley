import assert from 'node:assert/strict';
import test from 'node:test';
import { checkoutPolicy, matchesGuestQuote, parseGuestCheckout } from '../src/guest-checkout.ts';

const checkout = {
  name: ' Test Guest ', mobile: '+91 90000-00000', email: 'Guest@example.test',
  acceptPolicy: true, policyVersion: checkoutPolicy.version,
  expectedPricePaise: 12550, expectedDates: ['2027-01-03', '2027-01-02'],
};

test('guest checkout validates contact details and policy consent', () => {
  assert.deepEqual(parseGuestCheckout({ ...checkout, email: 'guest@example' }), { error: 'Enter a valid email address.' });
  for (const email of ['', ' ', null, undefined]) {
    const blank = parseGuestCheckout({ ...checkout, email });
    assert.ok('guest' in blank);
    assert.equal(blank.guest.email, '');
  }
  assert.deepEqual(parseGuestCheckout({ ...checkout, acceptPolicy: false }), { error: 'Accept the current ticket policy to continue.' });
  assert.deepEqual(parseGuestCheckout({ ...checkout, policyVersion: 'old' }), { error: 'Accept the current ticket policy to continue.' });
  const mobile = (value: string) => { const result = parseGuestCheckout({ ...checkout, mobile: value }); return 'guest' in result ? result.guest.mobile : null; };
  for (const value of ['98765 43210', '098765-43210', '919876543210', '+91 98765 43210', '(+91) 98765-43210']) assert.equal(mobile(value), '+919876543210', value);
  assert.equal(mobile('+971 50 123 4567'), '+971501234567');
  for (const value of ['incomplete', '12345678', '987654321', '98765432101', '0000000000', '1234567890', '5876543210', '+91 12345 67890', '+0123456789', '9'.repeat(31)]) {
    assert.equal(mobile(value), null, value);
  }
  const result = parseGuestCheckout(checkout);
  assert.ok('guest' in result);
  assert.equal(result.guest.email, 'guest@example.test');
  assert.equal(result.guest.mobile, '+919000000000');
});

test('guest reservations reject changed prices and covered dates', () => {
  const result = parseGuestCheckout(checkout);
  assert.ok('guest' in result);
  assert.equal(matchesGuestQuote(result.guest, 12550, ['2027-01-02', '2027-01-03']), true);
  assert.equal(matchesGuestQuote(result.guest, 12551, ['2027-01-02', '2027-01-03']), false);
  assert.equal(matchesGuestQuote(result.guest, 12550, ['2027-01-03']), false);
  assert.ok('error' in parseGuestCheckout({ ...checkout, expectedDates: ['2027-02-30'] }));
});
