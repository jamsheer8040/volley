'use client';

import QRCode from 'qrcode';
import { useEffect, useState } from 'react';
import type { TicketPreview } from '../../src/office.ts';
import { formatDate } from './request.ts';

type Image = { number: string; url: string };
const width = 800, height = 1130, edge = 56;

// Draws one ticket. The preview on screen is exactly the PNG that gets downloaded.
async function drawTicket({ event, venue, category, type, name, dates, test }: TicketPreview, { number, qr, code }: TicketPreview['tickets'][number]) {
  const style = getComputedStyle(document.documentElement);
  const color = (variable: string) => style.getPropertyValue(variable).trim();
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext('2d')!;
  const text = (value: string, y: number, size: number, fill: string, center = false) => {
    // Long names and venues shrink until they fit.
    do { context.font = `700 ${size}px ${style.fontFamily}`; size -= 1; } while (size > 14 && context.measureText(value).width > width - edge * 2);
    context.fillStyle = fill;
    context.textAlign = center ? 'center' : 'left';
    context.fillText(value, center ? width / 2 : edge, y, width - edge * 2);
  };
  context.fillStyle = 'white';
  context.fillRect(0, 0, width, height);
  context.fillStyle = color('--grape-dark');
  context.fillRect(0, 0, width, 160);
  text(event, 76, 38, 'white');
  text(venue, 122, 24, '#e9dbf7');
  text(`${category.toUpperCase()} · ${type === 'daily' ? 'DAILY TICKET' : 'SEASON PASS'}`, 224, 36, color('--text'));
  text(dates.length > 2 ? `${formatDate(dates[0])} to ${formatDate(dates.at(-1)!)} (${dates.length} match days)` : dates.map(formatDate).join(', '), 270, 28, color('--grape'));
  const code2d = document.createElement('canvas');
  await QRCode.toCanvas(code2d, qr, { errorCorrectionLevel: 'M', margin: 4, width: 560 });
  context.drawImage(code2d, (width - code2d.width) / 2, 290);
  text('Manual code', 880, 22, color('--text-muted'), true);
  text(code.split('').join(' '), 934, 46, color('--text'), true);
  text(number, 994, 28, color('--text'), true);
  text(name, 1030, 26, color('--text-muted'), true);
  text(`${type === 'daily' ? 'One entry only.' : 'One entry per match day.'} No refund. Keep this ticket private.`, 1060, 18, color('--text-muted'), true);
  if (test) {
    context.fillStyle = '#f66e42';
    context.fillRect(0, height - 60, width, 60);
    text('TEST TICKET - NOT VALID FOR ENTRY', height - 21, 24, color('--text'), true);
  }
  return { number, url: canvas.toDataURL('image/png') };
}

export default function TicketImages({ preview, pdfUrl }: { preview: TicketPreview; pdfUrl: string }) {
  const [images, setImages] = useState<Image[]>();
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let current = true;
    setImages(undefined);
    // The canvas needs the font to be ready, or the text is drawn in a different one.
    document.fonts.ready.then(() => Promise.all(preview.tickets.map((ticket) => drawTicket(preview, ticket))))
      .then((drawn) => { if (current) setImages(drawn); }, () => { if (current) setFailed(true); });
    return () => { current = false; };
  }, [preview]);

  return <>
    <h3>Ticket preview</h3>
    <p>{preview.tickets.length === 1 ? 'Download the ticket' : `Download all ${preview.tickets.length} tickets in one PDF, or each one`} as a file to send it yourself. Each QR code lets one person in, so send it only to the customer.</p>
    <a className="admin-download" href={pdfUrl} download>Download PDF ↓</a>
    {failed && <p className="admin-error">The preview could not be made. Use the PDF instead.</p>}
    {images && <ul className="ticket-images">{images.map(({ number, url }) => <li key={number}>
      <img src={url} alt={`Ticket ${number} with its QR code`} width={width} height={height} />
      <a className="admin-download" href={url} download={`ticket-${number}.png`}>Download PNG ↓</a>
    </li>)}</ul>}
  </>;
}
