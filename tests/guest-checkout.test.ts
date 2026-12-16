import assert from 'node:assert/strict';
import test from 'node:test';
import { checkoutPolicy, matchesGuestQuote, parseGuestCheckout } from '../src/guest-checkout.ts';

const checkout = {
  name: ' Test Guest ', mobile: '+91 90000-00000', email: 'Guest@example.test',
  confirmEmail: 'guest@example.test', acceptPolicy: true, policyVersion: checkoutPolicy.version,
  expectedPricePaise: 12550, expectedDates: ['2027-01-03', '2027-01-02'],
};

test('guest checkout validates contact details, confirmation and policy consent', () => {
  assert.deepEqual(parseGuestCheckout({ ...checkout, confirmEmail: 'typo@example.test' }), { error: 'The email addresses must match.' });
  assert.deepEqual(parseGuestCheckout({ ...checkout, acceptPolicy: false }), { error: 'Accept the current ticket policy to continue.' });
  assert.deepEqual(parseGuestCheckout({ ...checkout, policyVersion: 'old' }), { error: 'Accept the current ticket policy to continue.' });
  assert.deepEqual(parseGuestCheckout({ ...checkout, mobile: 'incomplete' }), { error: 'Enter a valid mobile number.' });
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
