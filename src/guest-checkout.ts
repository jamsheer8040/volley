import { isCalendarDate } from './schedule.ts';

export const checkoutPolicy = {
  version: 'preview-v1',
  text: 'All ticket sales are final. Tickets cannot be cancelled, refunded or exchanged under the standard ticket policy. Contact the tournament organizer for exceptional issues. Your statutory rights apply.',
} as const;

export type GuestCheckout = {
  name: string;
  mobile: string;
  email: string;
  policyVersion: string;
  expectedPricePaise: number;
  expectedDates: string[];
};

type Input = Record<string, unknown>;
const emailAddress = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const field = (value: unknown) => typeof value === 'string' ? value.trim() : '';

// Staff can leave the email out and do not accept the policy for the customer.
export function parseGuestCheckout(body: Input, byStaff = false): { guest: GuestCheckout } | { error: string } {
  const name = field(body.name);
  const rawMobile = field(body.mobile);
  const mobile = rawMobile.replace(/[ ()-]/g, '');
  const email = field(body.email).toLowerCase();
  const confirmation = field(body.confirmEmail).toLowerCase();

  if (!name || name.length > 120 || /[\x00-\x1f\x7f]/.test(name)) return { error: 'Enter a valid name.' };
  if (rawMobile.length > 30 || !/^\+?[0-9]{8,15}$/.test(mobile)) return { error: 'Enter a valid mobile number.' };
  if ((email || !byStaff) && (email.length > 254 || !emailAddress.test(email))) return { error: 'Enter a valid email address.' };
  if (!byStaff && email !== confirmation) return { error: 'The email addresses must match.' };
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
