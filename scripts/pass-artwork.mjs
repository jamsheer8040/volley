// Makes the green ELITE PASS and the orange COMPLIMENTARY PASS (vip) artwork from the normal ticket artwork, which stays as it is.
// Run "node scripts/pass-artwork.mjs" again after the normal artwork or a colour changes.
import { readFileSync, writeFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { PDFDocument } from 'pdf-lib';

const purple = '#3a1160', orange = '#f9703e', cream = '#fff4e0';
const colors = {
  // The logos keep their own colours, and the ball too where it does not disappear.
  elite: { ink: '#0b5c3c', card: '#1f9d68', cream: '#e6f6ed', footer: '#35c486' },
  vip: { top: orange, ball: '#6d3aa6' },
};
// The organiser's logo has orange letters, so on the orange pass it stands on a purple tab: left, bottom, right and corner.
const tab = { left: 24, bottom: 88, right: 140, corner: 12 };

// Replaces one piece of artwork, which must be there exactly once.
const once = (text, from, to) => { if (text.split(from).length !== 2) throw new Error(`Found ${text.split(from).length - 1} times: ${from}`); return text.replace(from, () => to); };
// "logo" is where the organiser's logo starts. Everything orange before it belongs to the ball, and the last orange is the footer.
function paint(text, pass, color, parts) {
  const at = text.indexOf(parts.logo);
  if (at < 0) throw new Error('The logo is missing');
  if (pass === 'vip') return once(text.slice(0, at).replaceAll(parts.color(orange), parts.color(color.ball)), parts.top(purple), parts.top(color.top)) + parts.tab + text.slice(at);
  const end = text.slice(at), footer = end.lastIndexOf(parts.fill(orange));
  return text.slice(0, at).replaceAll(parts.color(purple), parts.color(color.ink))
    + end.slice(0, footer).replaceAll(parts.color(orange), parts.color(color.card)).replaceAll(parts.color(cream), parts.color(color.cream)).replaceAll(parts.color(purple), parts.color(color.ink))
    + end.slice(footer).replaceAll(parts.color(orange), parts.color(color.footer));
}

const { left, bottom, right, corner } = tab, bend = corner * 0.4477;
const svg = readFileSync('public/ticket-background.svg', 'utf8');
const svgParts = {
  logo: '<image x="35" y="12"', color: (hex) => hex, fill: (hex) => `fill="${hex}"`,
  top: (hex) => `fill="${hex}" clip-path="url(#c1)"`,
  tab: `<path d="M${left} 0H${right}V${bottom - corner}A${corner} ${corner} 0 0 1 ${right - corner} ${bottom}H${left + corner}A${corner} ${corner} 0 0 1 ${left} ${bottom - corner}Z" fill="${purple}"/>\n`,
};
const number = (value) => String(Math.round(value * 1e4) / 1e4).replace(/^0\./, '.');
const pdfColor = (hex) => { const part = [1, 3, 5].map((at) => number(parseInt(hex.slice(at, at + 2), 16) / 255)).join(' '); return `${part} RG ${part} rg`; };
const pdfParts = {
  logo: 'q\n293.75 0 0 -221.875 109.375 259.375 cm', color: pdfColor, fill: pdfColor,
  top: (hex) => `${pdfColor(hex)}\n/G3 gs\n0 0 421 149 re`,
  tab: `q\n3.125 0 0 3.125 0 0 cm\n${pdfColor(purple)}\n/G3 gs\n${left} 0 m\n${right} 0 l\n${right} ${bottom - corner} l\n${right} ${bottom - bend} ${right - bend} ${bottom} ${right - corner} ${bottom} c\n`
    + `${left + corner} ${bottom} l\n${left + bend} ${bottom} ${left} ${bottom - bend} ${left} ${bottom - corner} c\nh\nf\nQ\n`,
};

for (const [pass, color] of Object.entries(colors)) {
  writeFileSync(`public/ticket-background-${pass}.svg`, paint(svg, pass, color, svgParts));
  const pdf = await PDFDocument.load(readFileSync('src/ticket-background.pdf'), { updateMetadata: false }), { node } = pdf.getPage(0);
  const content = inflateSync(node.Contents().contents).toString('latin1');
  pdf.context.delete(node.get(node.context.obj('Contents')));
  node.set(node.context.obj('Contents'), pdf.context.register(pdf.context.flateStream(paint(content, pass, color, pdfParts))));
  writeFileSync(`src/ticket-background-${pass}.pdf`, await pdf.save());
}
