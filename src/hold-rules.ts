import { eligibleSeasonDates, type AdmissionDay } from './schedule.ts';

export const holdMinutes = 10;
// Staff settle WhatsApp orders by hand, so their places stay reserved much longer.
export const orderHoldMinutes = 6 * 60;
export const orderTicketLimit = 10;

export function holdExpiration(days: readonly AdmissionDay[], now: Date, timeZone: string, minutes = holdMinutes): Date {
  const eligibleAt = (instant: number) => eligibleSeasonDates(days, new Date(instant), timeZone).length === days.length;
  let before = now.getTime();
  let after = before + minutes * 60_000;
  if (eligibleAt(after)) return new Date(after);

  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (eligibleAt(middle)) before = middle;
    else after = middle;
  }
  return new Date(after);
}
