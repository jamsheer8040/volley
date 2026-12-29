import type { TicketSet } from './tickets.ts';

// The ticket layout, shared by the PDF (ticket-pdf.ts) and the PNG (app/admin/ticket-images.tsx) so they always match.
// Positions are in pixels from the top left. The artwork is public/ticket-background.svg and src/ticket-background.pdf.
export const ticketSize = { width: 560, height: 793.28 };
export const qrArea = { x: 37.33, y: 294.5, side: 293.6 };
// Tapping the venue under the event name or the Location box opens the map.
export const venueAreas = [{ x: 37.33, y: 167, width: 375, height: 25 }, { x: 367, y: 635.5, width: 155.5, height: 73.5 }];

export type TicketFont = 'heading' | 'medium' | 'bold' | 'extraBold';
export type TicketText = { value: string; x: number; y: number; size: number; font: TicketFont; color: string; spacing?: number; upwards?: boolean };
// "readable" returns the text the font can show, or '' when nothing useful is left.
export type TextTools = { width: (value: string, font: TicketFont, size: number) => number; readable: (value: string) => string };

const purple = '#3a1160', label = '#66507c', small = '#4b3561', strip = '#2a0a49', white = '#ffffff';
const day = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const part = (options: Intl.DateTimeFormatOptions) => (date: string) => new Intl.DateTimeFormat('en-GB', { ...options, timeZone: 'UTC' }).format(new Date(date));
const shortDay = part({ day: 'numeric', month: 'short' }), longDay = part({ day: 'numeric', month: 'short', year: 'numeric' }), dayNumber = part({ day: 'numeric' });
const clock = (time: string) => new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' }).format(new Date(`2000-01-01T${time}Z`)).replace(/\s/g, ' ');
// Intl writes "2 Jan" as "Sat 2 Jan 2027"; the design has a comma after the weekday.
const oneDay = (date: string) => day.format(new Date(date)).replace(/^(\w+),? /, '$1, ');

export function ticketDates(dates: string[]) {
  const first = dates[0], last = dates.at(-1)!;
  if (first === last) return oneDay(first);
  if (first.slice(0, 7) === last.slice(0, 7)) return `${dayNumber(first)}-${longDay(last)}`;
  return `${first.slice(0, 4) === last.slice(0, 4) ? shortDay(first) : longDay(first)} - ${longDay(last)}`;
}

// HBM Ground has its own link from the organiser. Any other venue opens a map search for its name.
export const mapLink = (venue: string) => /\bHBM\b/i.test(venue) ? 'https://maps.app.goo.gl/r7kKEPudH9VsnbWi9'
  : `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(venue)}`;

export function ticketTexts({ booking, tickets, days, unitPricePaise, test }: TicketSet, index: number, { width, readable }: TextTools) {
  const texts: TicketText[] = [];
  const add = (value: string, x: number, y: number, size: number, font: TicketFont, color: string) => { texts.push({ value, x, y, size, font, color }); };

  const wrap = (value: string, font: TicketFont, size: number, room: number) => {
    const lines = [''];
    for (const word of value.split(' ')) {
      const next = `${lines.at(-1)} ${word}`.trim();
      if (!lines.at(-1) || width(next, font, size) <= room) lines[lines.length - 1] = next;
      else lines.push(word);
    }
    return lines;
  };
  // Long text gets smaller until it fits. Text that is still too long at the smallest size is cut.
  const fit = (value: string, font: TicketFont, size: number, room: number, limit = 1) => {
    const smallest = Math.max(8, size * 0.55);
    for (let next = size; ; next = Math.max(smallest, next - 0.5)) {
      const lines = wrap(value, font, next, room);
      if (lines.length <= limit && lines.every((line) => width(line, font, next) <= room)) return { lines, size: next };
      if (next > smallest) continue;
      return { size: next, lines: lines.slice(0, limit).map((line, row) => {
        let cut = line;
        const more = row === limit - 1 && lines.length > limit ? '...' : '';
        while (cut.length > 1 && width(cut + (more || (cut === line ? '' : '...')), font, next) > room) cut = cut.slice(0, -1);
        return cut === line ? line + more : cut.trim() + '...';
      }) };
    }
  };

  const ticket = tickets[index], season = booking.type === 'season', left = 37.33, right = 522.66, side = 366.66, sideRoom = right - side;
  const venue = readable(booking.venue);

  const title = fit(readable(booking.tournament) || 'Volleyball tournament', 'heading', 41.33, 340, 2);
  title.lines.forEach((line, row) => add(line, left, 159 - (title.lines.length - 1 - row) * 37, title.size, 'heading', white));
  const place = fit(venue, 'medium', 14, 375);
  add(place.lines[0], left, 184, place.size, 'medium', white);

  const open = days.find(({ date }) => date === booking.dates[0]);
  const gates = season ? `${booking.dates.length} match ${booking.dates.length === 1 ? 'day' : 'days'}`
    : [open?.gateOpen && `Gates open ${clock(open.gateOpen)}`, open?.gateClose && `${open.gateOpen ? 'close' : 'Gates close'} ${clock(open.gateClose)}`].filter(Boolean).join(', ');
  const gatesWidth = gates ? width(gates, 'medium', 14.66) : 0;
  const dates = fit(ticketDates(booking.dates), 'heading', 37.33, right - left - gatesWidth - 20);
  add(dates.lines[0], left, 241, dates.size, 'heading', purple);
  if (gates) add(gates, right - gatesWidth, 235, 14.66, 'medium', purple);

  add(`${booking.category},`, side, 321, 32.66, 'heading', purple);
  const product = fit(season ? 'season pass' : 'daily ticket', 'heading', 32.66, sideRoom);
  add(product.lines[0], side, 351, product.size, 'heading', purple);

  add('Manual code', side, 380, 11.33, 'medium', label);
  let codeSize = 33.33;
  const codeWidth = (size: number) => width(ticket.code, 'extraBold', size) + (ticket.code.length - 1) * size * 0.112;
  while (codeWidth(codeSize) > sideRoom) codeSize -= 0.5;
  texts.push({ value: ticket.code, x: side, y: 415, size: codeSize, font: 'extraBold', color: purple, spacing: codeSize * 0.112 });

  const field = (name: string, value: string, x: number, y: number, room: number) => {
    const { lines, size } = fit(value, 'bold', 13.33, room);
    add(name, x, y, 11.33, 'medium', label);
    add(lines[0], x, y + 15.5, size, 'bold', purple);
  };
  const price = `INR ${(unitPricePaise / 100).toFixed(2)}`;
  const name = readable(booking.name);
  // A name that the font cannot show in full is left out. A long one gets its own lines above the price.
  if (name !== booking.name.normalize('NFC').replace(/\s+/g, ' ').trim()) field('Paid', price, side, 495, sideRoom);
  else if (width(name, 'bold', 13.33) <= 72) { field('Name', name, side, 495, 72); field('Paid', price, 445.98, 495, right - 445.98); }
  else {
    const long = fit(name, 'bold', 13.33, sideRoom, 2), top = 473 - (long.lines.length - 1) * 15;
    add('Name', side, top - 15.5, 11.33, 'medium', label);
    long.lines.forEach((line, row) => add(line, side, top + row * 15, long.size, 'bold', purple));
    field('Paid', price, side, 495, sideRoom);
  }
  field('Ticket', `${ticket.number} (${index + 1} of ${tickets.length})`, side, 532, sideRoom);
  field('Booking', booking.reference, side, 570, sideRoom);

  const notes = readable(booking.notes.map(({ date, note }) => `${shortDay(date)}: ${note}`).join('  '));
  const changed = notes ? fit(notes, 'bold', 12, 310, 2) : undefined;
  changed?.lines.forEach((line, row) => add(line, left, 638 + row * 15, changed.size, 'bold', purple));
  const terms = fit(`${season ? 'One entry per match day.' : 'One entry on the date shown.'} No re-entry. No cancellation, refund or exchange. Keep this ticket private: the first person to use its code gets in.`, 'medium', 12, 272, 3);
  terms.lines.forEach((line, row) => add(line, left, 656 + (changed ? changed.lines.length * 15 - 11 : 0) + row * 16, terms.size, 'medium', small));

  add('Location', 414.31, 657, 11.33, 'medium', label);
  const location = fit(venue, 'bold', 13.6, 100, 2);
  location.lines.forEach((line, row) => add(line, 414.31, 674 + row * 16, location.size, 'bold', purple));

  // The number for the paper gate list, without a label, reading upwards along the right edge.
  texts.push({ value: String(ticket.serial), x: 547, y: 480, size: 20, font: 'extraBold', color: purple, spacing: 2, upwards: true });

  if (test) add('TEST TICKET - NOT VALID FOR ENTRY', left, 769, 16, 'extraBold', strip);
  add('Powered By', 386.48, 768, 10.66, 'medium', strip);
  return texts;
}
