import type { HoldRequest } from './checkout-holds.ts';
import { isCategory } from './inventory.ts';
import { isCalendarDate } from './schedule.ts';

// The website and the office send the same ticket selection.
export function parseHoldRequest(body: Record<string, unknown>): HoldRequest | undefined {
  const { id, type, category, quantity, date } = body;
  if (typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id) ||
      !isCategory(category) || typeof quantity !== 'number' || !Number.isInteger(quantity) || quantity < 1 || quantity > 99) return undefined;
  const selection = { id: id.toLowerCase(), category, quantity };
  if (type === 'daily') return isCalendarDate(date) ? { ...selection, type, date } : undefined;
  return type === 'season' && date == null ? { ...selection, type, date: null } : undefined;
}
