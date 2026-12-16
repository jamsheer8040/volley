export type AdmissionDay = {
  date: string;
  gateClose: string | null;
  status: 'DRAFT' | 'PUBLISHED' | 'CANCELLED';
};

export function isCalendarDate(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || value.slice(0, 4) < '1000') return false;
  const date = new Date(value + 'T00:00:00Z');
  return Number.isFinite(date.valueOf()) && date.toISOString().slice(0, 10) === value;
}

export function isClockTime(value: unknown): value is string {
  return typeof value === 'string' && /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(value);
}

export function isTimeZone(value: unknown): value is string {
  if (typeof value !== 'string' || !value || value.length > 100 || /^[+-]/.test(value)) return false;
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}

export function eligibleSeasonDates(days: readonly AdmissionDay[], confirmedAt: Date, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23',
  }).formatToParts(confirmedAt).map(({ type, value }) => [type, value]));
  const today = `${parts.year}-${parts.month}-${parts.day}`;
  const time = `${parts.hour}:${parts.minute}:${parts.second}`;
  return days.filter((day) => {
    const closingTime = day.gateClose?.length === 5 ? day.gateClose + ':00' : day.gateClose;
    return day.status === 'PUBLISHED' &&
      (day.date > today || (day.date === today && (!closingTime || time < closingTime)));
  }).map((day) => day.date).sort();
}

const shortDate = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

// What customers read about a changed day. The admin's own note comes last.
export function changeNote(note: string | null, previousDate: string | null, cancelled = false) {
  if (!note) return null;
  return `${cancelled ? 'Cancelled. ' : previousDate ? `Moved from ${shortDate.format(new Date(previousDate))}. ` : ''}${note}`;
}

export function localDate(instant: Date, timeZone: string) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en', {
    timeZone, year: 'numeric', month: '2-digit', day: '2-digit',
  }).formatToParts(instant).map(({ type, value }) => [type, value]));
  return `${parts.year}-${parts.month}-${parts.day}`;
}
