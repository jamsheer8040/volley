'use client';

import '@fontsource/hanken-grotesk/500.css';
import '@fontsource/hanken-grotesk/700.css';
import '@fontsource/hanken-grotesk/800.css';
import '@fontsource/passion-one/700.css';
import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import { artwork, qrArea, ticketSize, ticketTexts, type TicketFont } from '../../src/ticket-design.ts';
import type { TicketSet } from '../../src/tickets.ts';

type Picture = { number: string; url: string };
const scale = 2.5, width = ticketSize.width * scale, height = Math.round(ticketSize.height * scale);
const fonts: Record<TicketFont, [weight: number, family: string]> = {
  heading: [700, '"Passion One"'], medium: [500, '"Hanken Grotesk"'], bold: [700, '"Hanken Grotesk"'], extraBold: [800, '"Hanken Grotesk"'],
};
const fontOf = (font: TicketFont, size: number) => `${fonts[font][0]} ${size}px ${fonts[font][1]}, sans-serif`;

// Draws one ticket. The preview on screen is exactly the PNG that gets downloaded.
function drawTicket(set: TicketSet, index: number, background: HTMLImageElement) {
  const { number, qr } = set.tickets[index];
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  context.scale(scale, scale);
  context.drawImage(background, 0, 0, ticketSize.width, ticketSize.height);

  // Whole pixels keep the edges of the QR code sharp.
  const { modules } = QRCode.create(qr, { errorCorrectionLevel: 'M' });
  const cell = Math.floor(qrArea.side * scale / modules.size), start = { x: Math.round(qrArea.x * scale), y: Math.round(qrArea.y * scale) };
  context.setTransform(1, 0, 0, 1, 0, 0);
  context.fillStyle = 'black';
  for (let row = 0; row < modules.size; row++) {
    for (let column = 0; column < modules.size; column++) {
      if (modules.get(row, column)) context.fillRect(start.x + column * cell, start.y + row * cell, cell, cell);
    }
  }
  context.scale(scale, scale);

  const measure = (value: string, font: TicketFont, size: number) => { context.font = fontOf(font, size); return context.measureText(value).width; };
  for (const { value, x, y, size, font, color, spacing, upwards } of ticketTexts(set, index, { width: measure, readable: (text) => text.normalize('NFC').replace(/\s+/g, ' ').trim() })) {
    context.save();
    context.translate(x, y);
    if (upwards) context.rotate(-Math.PI / 2);
    let along = 0;
    for (const piece of spacing ? value : [value]) {
      const step = measure(piece, font, size);
      context.fillStyle = color;
      context.fillText(piece, along, 0);
      along += step + (spacing ?? 0);
    }
    context.restore();
  }
  return { number, url: canvas.toDataURL('image/png') };
}

async function drawTickets(set: TicketSet): Promise<Picture[]> {
  const background = new Image();
  background.src = `/${artwork(set)}.svg`;
  // The canvas needs the fonts to be ready, or the text is drawn in a different one.
  await Promise.all([background.decode(), ...(Object.keys(fonts) as TicketFont[]).map((font) => document.fonts.load(fontOf(font, 20)))]);
  return set.tickets.map((_, index) => drawTicket(set, index, background));
}

export default function TicketImages({ preview, pdf, pdfError }: { preview: TicketSet; pdf?: File; pdfError: string }) {
  const [images, setImages] = useState<Picture[]>();
  const [failed, setFailed] = useState(false);
  const [pdfUrl, setPdfUrl] = useState('');

  useEffect(() => {
    if (!pdf) return setPdfUrl('');
    const url = URL.createObjectURL(pdf);
    setPdfUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [pdf]);

  useEffect(() => {
    let current = true;
    setImages(undefined);
    setFailed(false);
    drawTickets(preview).then((drawn) => { if (current) setImages(drawn); }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [preview]);

  return <>
    <h3>Ticket preview</h3>
    <p>{preview.tickets.length === 1 ? 'Download the ticket' : `Download all ${preview.tickets.length} tickets in one PDF, or each one`} as a file to send it yourself. Each QR code lets one person in, so send it only to the customer.</p>
    {pdf && pdfUrl && <a className="admin-download" href={pdfUrl} download={pdf.name}>Download PDF ↓</a>}
    {!pdf && (pdfError ? <p className="admin-error">{pdfError}</p> : <p>Preparing the PDF…</p>)}
    {failed && <p className="admin-error">The preview could not be made. Use the PDF instead.</p>}
    {images && <ul className="ticket-images">{images.map(({ number, url }) => <li key={number}>
      <img src={url} alt={`Ticket ${number} with its QR code`} width={width} height={height} />
      <a className="admin-download" href={url} download={`ticket-${number}.png`}>Download PNG ↓</a>
    </li>)}</ul>}
  </>;
}
