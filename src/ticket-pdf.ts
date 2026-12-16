import { PDFDocument, rgb, StandardFonts, type PDFFont } from 'pdf-lib';
import QRCode from 'qrcode';
import { activeDays } from './bookings.ts';
import type { TicketSet } from './tickets.ts';

const day = new Intl.DateTimeFormat('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });
const shortDay = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
const clock = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
// The same grape colors as app/ticketing.css.
const dark = rgb(0.24, 0.07, 0.39), grape = rgb(0.44, 0.18, 0.66), ink = rgb(0.15, 0.07, 0.23), muted = rgb(0.42, 0.36, 0.48), orange = rgb(0.96, 0.43, 0.26), white = rgb(1, 1, 1);

// The built-in PDF fonts only cover Latin letters. Returns '' when nothing readable would be left.
function printable(font: PDFFont, text: string) {
  const known = new Set(font.getCharacterSet());
  const kept = [...text.normalize('NFC').replace(/\s+/g, ' ')].filter((char) => known.has(char.codePointAt(0)!)).join('').trim();
  return /[A-Za-z0-9]/.test(kept) ? kept : '';
}

function lines(font: PDFFont, text: string, size: number, width: number, limit: number) {
  const result = [''];
  for (const word of text.split(' ')) {
    const next = (result.at(-1) + ' ' + word).trim();
    if (font.widthOfTextAtSize(next, size) <= width) result[result.length - 1] = next;
    else if (result.length < limit) result.push(word);
    else break;
  }
  return result;
}

export async function ticketPdf({ booking, tickets, days: allDays, unitPricePaise, test }: TicketSet) {
  const days = activeDays(allDays);
  const pdf = await PDFDocument.create();
  const regular = await pdf.embedFont(StandardFonts.Helvetica);
  const bold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const event = printable(bold, booking.tournament) || 'Volleyball tournament';
  const season = booking.type === 'season';
  const dates = season ? `${shortDay.format(new Date(days[0].date))} - ${day.format(new Date(days.at(-1)!.date))}` : day.format(new Date(days[0].date));
  const at = (time: string) => clock.format(new Date(`2000-01-01T${time}Z`)).replace(/\s/g, ' ');
  const gates = [!season && days[0].gateOpen && `Gates open ${at(days[0].gateOpen)}`, !season && days[0].gateClose && `close ${at(days[0].gateClose)}`].filter(Boolean).join(', ');
  const notes = allDays.filter(({ note }) => note).map(({ date, note }) => `${shortDay.format(new Date(date))}: ${note}`).join('  ');
  pdf.setTitle(`${event} tickets ${booking.reference}`);

  for (const [index, ticket] of tickets.entries()) {
    const page = pdf.addPage([420, 595]); // A5
    const text = (value: string, x: number, y: number, size: number, font = regular, color = ink) => page.drawText(value, { x, y, size, font, color });
    const centered = (value: string, y: number, size: number, font = regular, color = ink) =>
      text(value, (420 - font.widthOfTextAtSize(value, size)) / 2, y, size, font, color);

    page.drawRectangle({ x: 0, y: 505, width: 420, height: 90, color: dark });
    lines(bold, event, 17, 364, 2).forEach((line, row) => text(line, 28, 561 - row * 20, 17, bold, white));
    lines(regular, printable(regular, booking.venue), 11, 364, 1).forEach((line) => text(line, 28, 517, 11, regular, white));
    page.drawRectangle({ x: 0, y: 501, width: 420, height: 4, color: grape });

    text(`${booking.category.toUpperCase()}  |  ${season ? 'SEASON PASS' : 'DAILY TICKET'}`, 28, 472, 17, bold);
    text(dates, 28, 451, 13, bold, grape);
    if (gates) text(gates, 28, 435, 10, regular, muted);

    const { modules } = QRCode.create(ticket.qr, { errorCorrectionLevel: 'M' });
    const side = 190, left = 115, top = 418, cell = side / modules.size;
    let path = '';
    for (let row = 0; row < modules.size; row++) {
      for (let column = 0; column < modules.size; column++) {
        if (modules.get(row, column)) path += `M${column * cell} ${row * cell}h${cell}v${cell}h${-cell}z`;
      }
    }
    page.drawSvgPath(path, { x: left, y: top, color: rgb(0, 0, 0) });

    centered('Manual code', 208, 10, regular, muted);
    centered(ticket.code.split('').join(' '), 184, 22, bold);

    const name = printable(regular, booking.name);
    const details: [string, string][] = [
      ['Ticket', `${ticket.number}  (${index + 1} of ${tickets.length})`], ['Booking', booking.reference],
      ...(name === booking.name ? [['Name', lines(regular, name, 10, 290, 1)[0]] as [string, string]] : []),
      ['Paid', `INR ${(unitPricePaise / 100).toFixed(2)}`],
    ];
    details.forEach(([label, value], row) => {
      text(label, 28, 156 - row * 16, 10, regular, muted);
      text(value, 90, 156 - row * 16, 10, bold);
    });

    const terms = `${season ? 'One entry per match day.' : 'One entry on the date shown.'} No re-entry. No cancellation, refund or exchange. Keep this ticket private: the first person to use its code gets in.`;
    const safeNotes = printable(regular, notes);
    if (safeNotes) lines(bold, safeNotes, 9, 364, 2).forEach((line, row) => text(line, 28, 84 - row * 11, 9, bold));
    lines(regular, terms, 8.5, 364, 3).forEach((line, row) => text(line, 28, 56 - row * 11, 8.5, regular, muted));
    if (test) {
      page.drawRectangle({ x: 0, y: 0, width: 420, height: 20, color: orange });
      centered('TEST TICKET - NOT VALID FOR ENTRY', 6, 10, bold);
    }
  }
  return await pdf.save();
}
