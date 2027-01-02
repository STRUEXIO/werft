import sharp from 'sharp';
import { PdfDoc } from '../src/platform/pdf.js';

export const scanLines = ['Nordlicht Lieferung 7429', 'Prüfung Gebäude München', 'Warehouse delivery 8532', 'Excluded appendix'];

export async function scanFixture() {
  const pdf = new PdfDoc('Scan');
  for (const [i, line] of scanLines.entries()) {
    if (i) pdf.newPage();
    const svg = `<svg width="1200" height="1600" xmlns="http://www.w3.org/2000/svg"><rect width="100%" height="100%" fill="white"/><text x="80" y="200" font-family="DejaVu Sans" font-size="54">${line}</text></svg>`;
    const jpeg = await sharp(Buffer.from(svg)).jpeg({ quality: 85 }).toBuffer();
    pdf.imageAt({ jpeg, width: 1200, height: 1600 }, 0, 0, 595, 842);
  }
  // Blank the writer's automatic footers without shifting PDF object offsets.
  const bytes = Buffer.from(pdf.bytes({ title: 'Scan' }));
  return Buffer.from(bytes.toString('latin1').replace(/BT \/F1 8 Tf 0\.45 g 50 28 Td .*? Tj ET 0 g/g,
    line => ' '.repeat(line.length)), 'latin1');
}
