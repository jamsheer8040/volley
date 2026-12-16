import { eligibleSeasonDates, type AdmissionDay } from './schedule.ts';

const holdDurationMs = 10 * 60_000;

export function holdExpiration(days: readonly AdmissionDay[], now: Date, timeZone: string): Date {
  const eligibleAt = (instant: number) => eligibleSeasonDates(days, new Date(instant), timeZone).length === days.length;
  let before = now.getTime();
  let after = before + holdDurationMs;
  if (eligibleAt(after)) return new Date(after);

  while (after - before > 1) {
    const middle = Math.floor((before + after) / 2);
    if (eligibleAt(middle)) before = middle;
    else after = middle;
  }
  return new Date(after);
}
