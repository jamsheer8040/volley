import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFString, degrees, rgb, type PDFFont } from 'pdf-lib';
import QRCode from 'qrcode';
import { mapLink, qrArea, ticketSize, ticketTexts, venueAreas, type TicketFont } from './ticket-design.ts';
import type { TicketSet } from './tickets.ts';

const files: Record<TicketFont, string> = {
  heading: 'passion-one/files/passion-one-latin-700-normal.woff', medium: 'hanken-grotesk/files/hanken-grotesk-latin-500-normal.woff',
  bold: 'hanken-grotesk/files/hanken-grotesk-latin-700-normal.woff', extraBold: 'hanken-grotesk/files/hanken-grotesk-latin-800-normal.woff',
};
const point = 0.75; // The layout is in pixels, a PDF in points.

// The fonts only cover Latin letters. Returns '' when nothing readable would be left.
function printable(font: PDFFont, text: string) {
  const known = new Set(font.getCharacterSet());
  const kept = [...text.normalize('NFC').replace(/\s+/g, ' ')].filter((char) => known.has(char.codePointAt(0)!)).join('').trim();
  return /[A-Za-z0-9]/.test(kept) ? kept : '';
}

export async function ticketPdf(set: TicketSet) {
  const { booking, tickets } = set;
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const [background] = await pdf.embedPdf(await readFile(join(process.cwd(), 'src/ticket-background.pdf')));
  const fonts = {} as Record<TicketFont, PDFFont>;
  for (const font of Object.keys(files) as TicketFont[]) {
    fonts[font] = await pdf.embedFont(await readFile(join(process.cwd(), 'node_modules/@fontsource', files[font])), { subset: true });
  }
  const tools = {
    width: (value: string, font: TicketFont, size: number) => fonts[font].widthOfTextAtSize(value, size),
    readable: (value: string) => printable(fonts.bold, value),
  };
  const width = ticketSize.width * point, height = ticketSize.height * point;
  const color = (hex: string) => rgb(...[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number]);
  pdf.setTitle(`${printable(fonts.bold, booking.tournament) || 'Volleyball'} tickets ${booking.reference}`);

  for (const [index, ticket] of tickets.entries()) {
    const page = pdf.addPage([width, height]); // A5
    page.drawPage(background, { x: 0, y: 0, width, height });

    const { modules } = QRCode.create(ticket.qr, { errorCorrectionLevel: 'M' });
    const cell = qrArea.side * point / modules.size;
    let path = '';
    for (let row = 0; row < modules.size; row++) {
      for (let column = 0; column < modules.size; column++) {
        if (modules.get(row, column)) path += `M${column * cell} ${row * cell}h${cell}v${cell}h${-cell}z`;
      }
    }
    page.drawSvgPath(path, { x: qrArea.x * point, y: height - qrArea.y * point, color: rgb(0, 0, 0) });

    for (const { value, x, y, size, font, color: fill, spacing, upwards } of ticketTexts(set, index, tools)) {
      let along = 0;
      for (const piece of spacing ? value : [value]) {
        page.drawText(piece, {
          x: (upwards ? x : x + along) * point, y: height - (upwards ? y - along : y) * point, rotate: degrees(upwards ? 90 : 0), size: size * point, font: fonts[font], color: color(fill),
        });
        along += tools.width(piece, font, size) + (spacing ?? 0);
      }
    }

    for (const area of venueAreas) {
      const link = pdf.context.register(pdf.context.obj({
        Type: 'Annot', Subtype: 'Link', Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: PDFString.of(mapLink(booking.venue)) },
        Rect: [area.x * point, height - (area.y + area.height) * point, (area.x + area.width) * point, height - area.y * point],
      }));
      page.node.addAnnot(link);
    }
  }
  return await pdf.save();
}
