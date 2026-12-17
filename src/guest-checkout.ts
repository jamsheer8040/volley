import { isCalendarDate } from './schedule.ts';

export const checkoutPolicy = {
  version: 'preview-v1',
  text: 'All ticket sales are final. Tickets cannot be cancelled, refunded or exchanged under the standard ticket policy. Contact the tournament organizer for exceptional issues. Your statutory rights apply.',
} as const;

export type GuestCheckout = {
  name: string;
  mobile: string;
  // Empty when the customer gave none.
  email: string;
  policyVersion: string;
  expectedPricePaise: number;
  expectedDates: string[];
};

type Input = Record<string, unknown>;
const emailAddress = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const field = (value: unknown) => typeof value === 'string' ? value.trim() : '';

// Indian numbers are saved as +91 and ten digits, so staff can reach them on WhatsApp.
// They may be typed with 0, 91 or +91 in front. Numbers from other countries must start with +.
export function parseMobile(value: string) {
  if (value.length > 30) return undefined;
  const mobile = value.replace(/[ ()-]/g, '');
  const indian = mobile.match(/^(?:\+?91|0)?([6-9]\d{9})$/);
  if (indian) return '+91' + indian[1];
  return /^\+(?!91)[1-9]\d{7,14}$/.test(mobile) ? mobile : undefined;
}

// The email can be left out. Staff do not accept the policy for the customer.
export function parseGuestCheckout(body: Input, byStaff = false): { guest: GuestCheckout } | { error: string } {
  const name = field(body.name);
  const mobile = parseMobile(field(body.mobile));
  const email = field(body.email).toLowerCase();

  if (!name || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) return { error: 'Enter a valid name.' };
  if (!mobile) return { error: 'Enter a valid 10-digit mobile number. For a number outside India, start with + and the country code.' };
  if (email && (email.length > 254 || !emailAddress.test(email))) return { error: 'Enter a valid email address.' };
  if (!byStaff && (body.acceptPolicy !== true || body.policyVersion !== checkoutPolicy.version)) {
    return { error: 'Accept the current ticket policy to continue.' };
  }
  const price = body.expectedPricePaise;
  const dates = body.expectedDates;
  if (typeof price !== 'number' || !Number.isInteger(price) || price < 1 || price > 4_294_967_295 ||
      !Array.isArray(dates) || !dates.length || !dates.every(isCalendarDate) || new Set(dates).size !== dates.length) {
    return { error: 'Refresh the ticket selection and try again.' };
  }
  return { guest: { name, mobile, email, policyVersion: byStaff ? 'staff-sale' : checkoutPolicy.version, expectedPricePaise: price, expectedDates: [...dates].sort() } };
}

export function matchesGuestQuote(guest: GuestCheckout, price: number, sortedDates: readonly string[]) {
  return price === guest.expectedPricePaise && sortedDates.length === guest.expectedDates.length &&
    sortedDates.every((date, index) => date === guest.expectedDates[index]);
}
