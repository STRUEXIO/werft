import sharp from 'sharp';
import type { PlanColor, PlanElement, PlanSeatingDto } from '@werft/contracts';
import { choicesText, effectiveElement, markerNumbers, planTotals, rowSeatSize, seatPositions, SEAT_R } from '@werft/domain';
import { PdfDoc, pdfString, textWidth } from '../../platform/pdf.js';

/**
 * ADR 0357: a plan as PDF – page 1 landscape with the drawing (background picture, grid, elements, seats, marker
 * numbers), then the legend (everything with a name, who or note) and the totals.
 */
type Rgb = [number, number, number];
export const PLAN_RGB: Record<PlanColor, { fill: Rgb; stroke: Rgb }> = {
  neutral: { fill: [0.96, 0.96, 0.96], stroke: [0.35, 0.35, 0.38] },
  blue: { fill: [0.86, 0.92, 1], stroke: [0.15, 0.39, 0.75] },
  green: { fill: [0.86, 0.96, 0.88], stroke: [0.09, 0.5, 0.25] },
  amber: { fill: [1, 0.95, 0.8], stroke: [0.7, 0.45, 0.05] },
  red: { fill: [1, 0.89, 0.89], stroke: [0.75, 0.15, 0.15] },
  violet: { fill: [0.93, 0.9, 1], stroke: [0.45, 0.3, 0.75] },
};
export const KIND_WORD: Record<PlanElement['kind'], string> = { round: 'Runder Tisch', rect: 'Eckiger Tisch', row: 'Stuhlreihe', area: 'Fläche', stage: 'Bühne/Stand', marker: 'Markierung', text: 'Text', wall: 'Wand' };

const f = (n: number) => n.toFixed(2);
const rgb = (c: Rgb) => c.map((x) => x.toFixed(3)).join(' ');
/** circle as four Bézier curves */
function circle(cx: number, cy: number, r: number) {
  const k = 0.5523 * r;
  return `${f(cx + r)} ${f(cy)} m ${f(cx + r)} ${f(cy + k)} ${f(cx + k)} ${f(cy + r)} ${f(cx)} ${f(cy + r)} c ${f(cx - k)} ${f(cy + r)} ${f(cx - r)} ${f(cy + k)} ${f(cx - r)} ${f(cy)} c ${f(cx - r)} ${f(cy - k)} ${f(cx - k)} ${f(cy - r)} ${f(cx)} ${f(cy - r)} c ${f(cx + k)} ${f(cy - r)} ${f(cx + r)} ${f(cy - k)} ${f(cx + r)} ${f(cy)} c`;
}
/** text centred on (0, y) in the current coordinate system, shrunk to fit `maxW` */
function centred(s: string, y: number, size: number, maxW: number, o: { bold?: boolean; color?: Rgb } = {}) {
  if (!s) return '';
  let fs = size;
  while (fs > 4 && textWidth(s, fs, o.bold) > maxW) fs -= 0.5;
  let t = s;
  while (t.length > 1 && textWidth(t, fs, o.bold) > maxW) t = t.slice(0, -2) + '…';
  const w = textWidth(t, fs, o.bold);
  return `BT /${o.bold ? 'F2' : 'F1'} ${f(fs)} Tf ${o.color ? `${rgb(o.color)} rg ` : '0 g '}${f(-w / 2)} ${f(y - fs * 0.35)} Td ${pdfString(t)} Tj ET`;
}

type Eff = ReturnType<typeof effectiveElement<PlanElement>>;
/** second line on a table: occupancy of a guest-list table, otherwise „who“ */
const sub = (e: Eff) => (e.taken !== null ? `${e.taken}/${e.seats}` : e.who);
/** seats: taken ones filled in the element's colour (first come first), free ones white */
function seatOps(e: Eff, c: { fill: Rgb; stroke: Rgb }, seat: (x: number, y: number) => string) {
  if (!e.seats) return '';
  const pos = seatPositions(e);
  const taken = Math.min(pos.length, e.taken ?? 0);
  const out = [];
  if (taken) out.push(`${rgb(c.stroke)} rg ${rgb(c.stroke)} RG 0.6 w ${pos.slice(0, taken).map((p) => seat(p.x, p.y)).join(' ')} B`);
  if (pos.length > taken) out.push(`1 1 1 rg ${rgb(c.stroke)} RG 0.6 w ${pos.slice(taken).map((p) => seat(p.x, p.y)).join(' ')} B`);
  return out.join(' ');
}

export interface PlanForPdf {
  title: string;
  width: number;
  height: number;
  grid: boolean;
  notes: string;
  elements: PlanElement[];
  seating?: PlanSeatingDto | null;
}

/**
 * `names` (only for people who see person data): who sits at which guest-list table – then the legend lists them;
 * without, the legend shows occupancy and choices only (caterer, link).
 */
export async function renderPlanPdf(plan: PlanForPdf, background: Buffer | null, names: Map<string, string[]> | null = null): Promise<Uint8Array> {
  const tables = plan.seating?.tables;
  const elements = plan.elements.map((e) => effectiveElement(e, tables));
  const doc = new PdfDoc(plan.title, { landscape: true });
  doc.text(plan.title, { size: 16, bold: true, gap: 4 });
  // drawing area below the title
  const top = doc.y - 4;
  const availW = doc.width, availH = top - 50;
  const s = Math.min(availW / plan.width, availH / plan.height);
  const W = plan.width * s, H = plan.height * s;
  const ox = doc.left + (availW - W) / 2, oy = top; // top-left corner of the plan (PDF y grows upwards)
  const X = (x: number) => ox + x * s;
  const Y = (y: number) => oy - y * s;
  // clip to the plan so elements outside do not spill over the page
  doc.raw(`q ${f(ox)} ${f(oy - H)} ${f(W)} ${f(H)} re W n`);
  if (background) {
    const { data, info } = await sharp(background).resize({ width: 2000, height: 2000, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer({ resolveWithObject: true });
    doc.imageAt({ jpeg: data, width: info.width, height: info.height }, ox, oy - H, W, H);
  } else if (plan.grid) {
    const lines: string[] = [];
    for (let x = 0; x <= plan.width; x += 50) lines.push(`${f(X(x))} ${f(oy)} m ${f(X(x))} ${f(oy - H)} l`);
    for (let y = 0; y <= plan.height; y += 50) lines.push(`${f(ox)} ${f(Y(y))} m ${f(ox + W)} ${f(Y(y))} l`);
    doc.raw(`0.9 G 0.3 w ${lines.join(' ')} S`);
  }
  const numbers = markerNumbers(elements);
  for (const e of elements) {
    const c = PLAN_RGB[e.color] ?? PLAN_RGB.neutral;
    const w = e.w * s, h = e.h * s;
    const a = (-e.rot * Math.PI) / 180;
    const ops: string[] = [`q ${f(Math.cos(a))} ${f(Math.sin(a))} ${f(-Math.sin(a))} ${f(Math.cos(a))} ${f(X(e.x))} ${f(Y(e.y))} cm`];
    const seat = (x: number, y: number) => circle(x * s, -y * s, SEAT_R * s);
    const label = e.label || '';
    const fs = Math.max(5, Math.min(11, Math.min(h, w) * 0.28));
    switch (e.kind) {
      case 'round':
        ops.push(`${rgb(c.fill)} rg ${rgb(c.stroke)} RG 0.8 w ${circle(0, 0, w / 2)} B`);
        ops.push(seatOps(e, c, seat));
        ops.push(centred(label, sub(e) ? fs * 0.45 : 0, fs, w * 0.85, { bold: true }));
        if (sub(e)) ops.push(centred(sub(e), -fs * 0.75, fs * 0.75, w * 0.85, { color: [0.35, 0.35, 0.35] }));
        break;
      case 'rect':
      case 'stage':
        ops.push(`${rgb(c.fill)} rg ${rgb(c.stroke)} RG 0.8 w ${f(-w / 2)} ${f(-h / 2)} ${f(w)} ${f(h)} re B`);
        if (e.kind === 'rect') ops.push(seatOps(e, c, seat));
        ops.push(centred(label, sub(e) ? fs * 0.45 : 0, fs, w * 0.9, { bold: true }));
        if (sub(e)) ops.push(centred(sub(e), -fs * 0.75, fs * 0.75, w * 0.9, { color: [0.35, 0.35, 0.35] }));
        break;
      case 'row': {
        const q = rowSeatSize(e) * s;
        ops.push(`1 1 1 rg ${rgb(c.stroke)} RG 0.6 w ${seatPositions(e).map((p) => `${f(p.x * s - q / 2)} ${f(-q / 2)} ${f(q)} ${f(q)} re`).join(' ')} B`);
        if (label) ops.push(centred(label, q / 2 + 7, 7.5, Math.max(w, 60), { bold: true, color: c.stroke }));
        break;
      }
      case 'area':
        ops.push(`${rgb(c.stroke)} RG 1 w [4 3] 0 d ${f(-w / 2)} ${f(-h / 2)} ${f(w)} ${f(h)} re S [] 0 d`);
        // name in the top-left corner, so tables and stages inside the area stay readable
        if (label) ops.push(`q 1 0 0 1 ${f(-w / 2 + 4 + Math.min(w * 0.45, textWidth(label, 9, true)) / 2)} ${f(h / 2 - 9)} cm ${centred(label, 0, 9, w * 0.9, { bold: true, color: c.stroke })} Q`);
        break;
      case 'wall':
        ops.push(`0.25 0.25 0.28 rg ${f(-w / 2)} ${f(-h / 2)} ${f(w)} ${f(h)} re f`);
        break;
      case 'marker': {
        const r = Math.max(w, h) / 2;
        ops.push(`${rgb(c.stroke)} rg ${circle(0, 0, r)} f`);
        ops.push(centred(String(numbers.get(e.id) ?? ''), 0, Math.max(5, r * 1.1), r * 1.8, { bold: true, color: [1, 1, 1] }));
        break;
      }
      case 'text':
        ops.push(centred(label, 0, Math.max(5, Math.min(28, h * 0.7)), Math.max(w, 20), { bold: true, color: c.stroke }));
        break;
    }
    ops.push('Q');
    doc.raw(ops.join(' '));
  }
  doc.raw(`Q 0.6 G 0.5 w ${f(ox)} ${f(oy - H)} ${f(W)} ${f(H)} re S 0 G`);
  // legend
  const listed = elements.filter((e) => e.kind !== 'wall' && e.kind !== 'text' && (e.label || e.who || e.note || e.kind === 'marker'));
  const totals = planTotals(elements);
  if (listed.length || plan.notes.trim() || totals.seats) {
    doc.newPage();
    doc.text('Legende', { size: 13, bold: true, gap: 4 });
    const parts = [totals.tables ? `${totals.tables} ${totals.tables === 1 ? 'Tisch' : 'Tische'}` : '', totals.rows ? `${totals.rows} ${totals.rows === 1 ? 'Stuhlreihe' : 'Stuhlreihen'}` : '', totals.seats ? `${totals.seats} ${totals.seats === 1 ? 'Platz' : 'Plätze'}` : ''].filter(Boolean);
    if (parts.length) doc.text(parts.join(' · '), { size: 10, gap: 6 });
    if (plan.seating) {
      const taken = elements.reduce((n, e) => n + (e.taken ?? 0), 0);
      doc.text(`Gästeliste: ${taken} ${taken === 1 ? 'Person sitzt' : 'Personen sitzen'} an Tischen im Plan${plan.seating.unseated ? `, ${plan.seating.unseated} noch ohne Platz` : ''}.`, { size: 10, gap: 6 });
    }
    if (plan.notes.trim()) doc.text(plan.notes, { size: 10, gap: 8 });
    if (listed.length) {
      const L = doc.left;
      const cols = [
        { x: L, width: 28 },
        { x: L + 32, width: 190 },
        { x: L + 226, width: 90 },
        { x: L + 320, width: 44 },
        { x: L + 368, width: 170 },
        { x: L + 542, width: doc.width - 542 },
      ];
      doc.row(['Nr.', 'Bezeichnung', 'Art', 'Plätze', 'Wer', plan.seating ? 'Gäste · Notiz' : 'Notiz'].map((text, i) => ({ text, ...cols[i]!, bold: true })), { fill: [0.93, 0.93, 0.93] });
      for (const e of listed) {
        const seats = e.taken !== null ? `${e.taken}/${e.seats}` : e.seats ? String(e.seats) : '';
        const guests = e.table ? [names?.get(e.table.id)?.join(', ') ?? '', choicesText(e.table.choices)].filter(Boolean).join(' – ') : '';
        doc.row([numbers.has(e.id) ? String(numbers.get(e.id)) : '', e.label, KIND_WORD[e.kind], seats, e.who, [guests, e.note].filter(Boolean).join(' · ')].map((text, i) => ({ text, ...cols[i]! })));
      }
    }
  }
  return doc.bytes({ title: plan.title });
}
