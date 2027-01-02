import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import fontkit from '@pdf-lib/fontkit';
import { PDFDocument, PDFString, concatTransformationMatrix, degrees, popGraphicsState, pushGraphicsState, rgb, type PDFEmbeddedPage, type PDFFont, type PDFPage } from 'pdf-lib';
import QRCode from 'qrcode';
import { printLayouts, type PerPage } from './print-layouts.ts';
import { artwork, mapLink, qrArea, ticketSize, ticketTexts, venueAreas, type TicketFont } from './ticket-design.ts';
import type { TicketSet } from './tickets.ts';

const files: Record<TicketFont, string> = {
  heading: 'passion-one/files/passion-one-latin-700-normal.woff', medium: 'hanken-grotesk/files/hanken-grotesk-latin-500-normal.woff',
  bold: 'hanken-grotesk/files/hanken-grotesk-latin-700-normal.woff', extraBold: 'hanken-grotesk/files/hanken-grotesk-latin-800-normal.woff',
};
const point = 0.75; // The layout is in pixels, a PDF in points.
const width = ticketSize.width * point, height = ticketSize.height * point; // A5

// The fonts only cover Latin letters. Returns '' when nothing readable would be left.
function printable(known: Set<number>, text: string) {
  const kept = [...text.normalize('NFC').replace(/\s+/g, ' ')].filter((char) => known.has(char.codePointAt(0)!)).join('').trim();
  return /[A-Za-z0-9]/.test(kept) ? kept : '';
}

// A new PDF, and a function that draws one of these tickets at the bottom left of a page.
async function ticketDocument(sets: TicketSet[]) {
  const pdf = await PDFDocument.create();
  pdf.registerFontkit(fontkit);
  const backgrounds: Record<string, PDFEmbeddedPage> = {};
  for (const name of new Set(sets.map(artwork))) [backgrounds[name]] = await pdf.embedPdf(await readFile(join(process.cwd(), 'src', `${name}.pdf`)));
  const fonts = {} as Record<TicketFont, PDFFont>;
  for (const font of Object.keys(files) as TicketFont[]) {
    fonts[font] = await pdf.embedFont(await readFile(join(process.cwd(), 'node_modules/@fontsource', files[font])), { subset: true });
  }
  const known = new Set(fonts.bold.getCharacterSet());
  const tools = {
    width: (value: string, font: TicketFont, size: number) => fonts[font].widthOfTextAtSize(value, size),
    readable: (value: string) => printable(known, value),
  };
  const color = (hex: string) => rgb(...[1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16) / 255) as [number, number, number]);
  const setTitle = (event: string, name: string) => pdf.setTitle(`${printable(known, event) || 'Volleyball'} tickets ${name}`);

  const draw = (page: PDFPage, set: TicketSet, index: number) => {
    page.drawPage(backgrounds[artwork(set)], { x: 0, y: 0, width, height });

    const { modules } = QRCode.create(set.tickets[index].qr, { errorCorrectionLevel: 'M' });
    const cell = qrArea.side * point / modules.size;
    let path = '';
    for (let row = 0; row < modules.size; row++) {
      for (let column = 0; column < modules.size; column++) {
        // Dark squares next to each other become one shape, which keeps the file small.
        const start = column;
        while (column < modules.size && modules.get(row, column)) column++;
        const wide = (column - start) * cell;
        if (wide) path += `M${start * cell} ${row * cell}h${wide}v${cell}h${-wide}z`;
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
  };
  return { pdf, draw, setTitle };
}

// The customer's own file, with one ticket on each A5 page.
export async function ticketPdf(set: TicketSet) {
  const { booking, tickets } = set;
  const { pdf, draw, setTitle } = await ticketDocument([set]);
  setTitle(booking.tournament, booking.reference);
  for (const index of tickets.keys()) {
    const page = pdf.addPage([width, height]);
    draw(page, set, index);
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

export type PrintTicket = { set: TicketSet; index: number };
// Home printers leave the outer few millimetres of the paper empty, so the tickets stay inside a margin.
const a4 = { short: 595.28, long: 841.89 }, margin = 16;

// A4 pages for the office printer: one, two, four or eight tickets, with lines to cut along.
export async function ticketSheets(tickets: PrintTicket[], perPage: PerPage) {
  const { pdf, draw, setTitle } = await ticketDocument(tickets.map(({ set }) => set));
  setTitle(tickets[0].set.booking.tournament, 'to print');
  // Eight tickets are small already, so less paper is left empty between them.
  const { columns, rows, wide } = printLayouts[perPage], gap = perPage === 8 ? 8 : 16;
  const [pageWidth, pageHeight] = wide ? [a4.long, a4.short] : [a4.short, a4.long];
  const scale = Math.min((pageWidth - 2 * margin - (columns - 1) * gap) / columns / width, (pageHeight - 2 * margin - (rows - 1) * gap) / rows / height);
  const left = (pageWidth - columns * width * scale - (columns - 1) * gap) / 2, bottom = (pageHeight - rows * height * scale - (rows - 1) * gap) / 2;
  const cut = { thickness: 0.5, color: rgb(0.6, 0.6, 0.6), dashArray: [4, 4] };
  for (let first = 0; first < tickets.length; first += perPage) {
    // A big file takes a while, so let gate scans and sales through after every page.
    await new Promise(setImmediate);
    const page = pdf.addPage([pageWidth, pageHeight]);
    for (const [place, { set, index }] of tickets.slice(first, first + perPage).entries()) {
      const x = left + (place % columns) * (width * scale + gap), y = bottom + (rows - 1 - Math.floor(place / columns)) * (height * scale + gap);
      page.pushOperators(pushGraphicsState(), concatTransformationMatrix(scale, 0, 0, scale, x, y));
      draw(page, set, index);
      page.pushOperators(popGraphicsState());
    }
    for (let column = 1; column < columns; column++) {
      const x = left + column * (width * scale + gap) - gap / 2;
      page.drawLine({ start: { x, y: 0 }, end: { x, y: pageHeight }, ...cut });
    }
    if (rows === 2) page.drawLine({ start: { x: 0, y: pageHeight / 2 }, end: { x: pageWidth, y: pageHeight / 2 }, ...cut });
  }
  return await pdf.save({ objectsPerTick: 10 });
}
