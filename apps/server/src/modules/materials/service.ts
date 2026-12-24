import { randomUUID } from 'node:crypto';
import { and, asc, eq, sql } from 'drizzle-orm';
import { MATERIAL_ROWS_MAX, type MaterialCount, type MaterialImportDto, type MaterialListDto, type MaterialRow } from '@werft/contracts';
import { forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { PdfDoc } from '../../platform/pdf.js';
import { xlsx, type XlsxCell } from '../../platform/xlsx.js';
import { ctxSees } from '../access/service.js';
import { touchActivity } from '../projects/repository.js';
import { plans, type ResourcesCtx } from '../resources/service.js';
import { readTable } from '../runsheets/table.js';

/**
 * ADR 0347: material and rental lists in the resources tool – same rights as planning (leads and members with
 * „Bearbeiten“; guests only when the tool is shared with them, then read-only). Visible like their area.
 */
type Row = typeof schema.materialList.$inferSelect;
const { materialList } = schema;
const ZERO: MaterialCount = { out: 0, back: 0, broken: 0 };

function reader(ctx: ResourcesCtx) {
  if (!plans(ctx)) throw forbidden('Materiallisten sehen und führen Leitung und Mitglieder mit „Bearbeiten“.');
}
function writer(ctx: ResourcesCtx) {
  reader(ctx);
  if (ctx.role === 'guest') throw forbidden('Materiallisten führen Leitung und Mitglieder mit „Bearbeiten“.');
}

export function toDto(r: Row): MaterialListDto {
  return { id: r.id, projectId: r.projectId, areaId: r.areaId, title: r.title, outDay: r.outDay, backDay: r.backDay, eventId: r.eventId, notes: r.notes, rows: r.rows, counts: r.counts, createdAt: r.createdAt.toISOString(), updatedAt: r.updatedAt.toISOString(), version: r.version };
}
async function emitChanged(tx: Tx, ctx: ResourcesCtx, opId: string, r: Row) {
  const dto = toDto(r);
  await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'material.changed', actorId: ctx.actor.id, opId, entityId: r.id, payload: { id: r.id }, area: r.areaId });
  await touchActivity(tx, ctx.projectId);
  return dto;
}
async function visible(q: Tx | typeof db, ctx: ResourcesCtx, id: string, lock = false) {
  const base = q.select().from(materialList).where(and(eq(materialList.id, id), eq(materialList.projectId, ctx.projectId)));
  const [row] = lock ? await (base as unknown as { for: (m: 'update') => Promise<Row[]> }).for('update') : await base;
  if (!row || !ctxSees(ctx, row.areaId)) throw notFound('Diese Materialliste gibt es nicht (mehr).');
  return row;
}

/** ADR 0352: the event must be in this project and visible */
async function checkEvent(q: Tx | typeof db, ctx: ResourcesCtx, eventId: string | null | undefined) {
  if (!eventId) return;
  const [e] = await q.select({ areaId: schema.projectEvent.areaId }).from(schema.projectEvent).where(and(eq(schema.projectEvent.id, eventId), eq(schema.projectEvent.projectId, ctx.projectId)));
  if (!e || !ctxSees(ctx, e.areaId)) throw unprocessable('Diesen Termin gibt es hier nicht.', { eventId: ['unbekannt'] });
}

export async function list(ctx: ResourcesCtx): Promise<MaterialListDto[]> {
  reader(ctx);
  const rows = await db.select().from(materialList).where(eq(materialList.projectId, ctx.projectId)).orderBy(asc(materialList.createdAt)).limit(500);
  return rows.filter((r) => ctxSees(ctx, r.areaId)).map(toDto);
}
export async function detail(ctx: ResourcesCtx, id: string) {
  reader(ctx);
  return toDto(await visible(db, ctx, id));
}

export async function create(ctx: ResourcesCtx, input: { opId: string; id?: string; title: string; areaId?: string | null; outDay?: string | null; backDay?: string | null; eventId?: string | null; rows?: MaterialRow[] }) {
  writer(ctx);
  return runOperation<MaterialListDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'material.create', request: { projectId: ctx.projectId, ...input } }, 201, async (tx) => {
    const areaId = input.areaId ?? null;
    if (areaId) {
      const [a] = await tx.select({ id: schema.area.id }).from(schema.area).where(and(eq(schema.area.id, areaId), eq(schema.area.projectId, ctx.projectId)));
      if (!a || !ctxSees(ctx, areaId)) throw unprocessable('Diesen Bereich gibt es hier nicht.', { areaId: ['unbekannt'] });
    }
    await checkEvent(tx, ctx, input.eventId);
    const [row] = await tx
      .insert(materialList)
      .values({ id: input.id ?? randomUUID(), workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId, eventId: input.eventId ?? null, title: input.title, outDay: input.outDay ?? null, backDay: input.backDay ?? null, rows: input.rows ?? [], createdBy: ctx.actor.id })
      .onConflictDoNothing()
      .returning();
    if (!row) throw unprocessable('Diese Kennung ist schon vergeben.');
    return emitChanged(tx, ctx, input.opId, row);
  });
}

export async function update(ctx: ResourcesCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<Pick<Row, 'title' | 'outDay' | 'backDay' | 'notes' | 'rows' | 'eventId'>> }) {
  writer(ctx);
  return runOperation<MaterialListDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'material.update', request: { id, ...input } }, 200, async (tx) => {
    const row = await visible(tx, ctx, id, true);
    if (row.version !== input.expectedVersion) throw versionConflict(toDto(row));
    if (input.patch.eventId) await checkEvent(tx, ctx, input.patch.eventId);
    // counts of removed rows go with them
    const counts = input.patch.rows ? Object.fromEntries(Object.entries(row.counts).filter(([k]) => input.patch.rows!.some((r) => r.id === k))) : row.counts;
    const [next] = await tx.update(materialList).set({ ...input.patch, counts, updatedAt: new Date(), version: row.version + 1 }).where(eq(materialList.id, id)).returning();
    return emitChanged(tx, ctx, input.opId, next!);
  });
}

/** One counting step – atomic on the row's field, never below zero; does not change `version` */
export async function count(ctx: ResourcesCtx, id: string, input: { opId: string; rowId: string; field: 'out' | 'back' | 'broken'; delta?: number; value?: number }) {
  writer(ctx);
  return runOperation<MaterialListDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'material.count', request: { id, ...input } }, 200, async (tx) => {
    const row = await visible(tx, ctx, id, true);
    if (!row.rows.some((r) => r.id === input.rowId)) throw unprocessable('Diese Zeile gibt es nicht (mehr).');
    const cur = { ...ZERO, ...(row.counts[input.rowId] ?? {}) };
    cur[input.field] = Math.max(0, Math.min(100_000, input.value ?? cur[input.field] + (input.delta ?? 0)));
    const [next] = await tx
      .update(materialList)
      .set({ counts: sql`jsonb_set(${materialList.counts}, ${`{${input.rowId}}`}::text[], ${JSON.stringify(cur)}::jsonb)`, updatedAt: new Date() })
      .where(eq(materialList.id, id))
      .returning();
    return emitChanged(tx, ctx, input.opId, next!);
  });
}

export async function remove(ctx: ResourcesCtx, id: string, opId: string) {
  writer(ctx);
  return runOperation<{ id: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'material.remove', request: { id } }, 200, async (tx) => {
    const row = await visible(tx, ctx, id, true);
    await tx.delete(materialList).where(eq(materialList.id, id));
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'material.removed', actorId: ctx.actor.id, opId, entityId: id, payload: { id }, area: row.areaId });
    return { id };
  });
}

/* ---------- table and PDF ---------- */

export const missingOf = (c: MaterialCount) => Math.max(0, c.out - c.back - c.broken);
const countOf = (r: Row, id: string) => ({ ...ZERO, ...(r.counts[id] ?? {}) });

const HEADERS: [keyof MaterialRow, RegExp][] = [
  ['group', /^(gruppe|kategorie|bereich|group|category)$/],
  ['name', /^(artikel|material|bezeichnung|name|was|gegenstand|position|item)$/],
  ['qty', /^(menge|anzahl|stück|stk\.?|qty|quantity|soll)$/],
  ['supplier', /^(lieferant|verleih|vermieter|von|firma|supplier|rental)$/],
  ['note', /^(notiz|bemerkung|hinweis|note|anmerkung)$/],
];
export function importMaterial(table: string[][]): { rows: MaterialRow[]; warnings: string[] } {
  const filled = table.filter((r) => r.some((c) => c.trim()));
  const warnings: string[] = [];
  if (!filled.length) return { rows: [], warnings: ['Keine Zeilen gefunden.'] };
  const known = (c: string) => HEADERS.find(([, re]) => re.test(c.trim().toLowerCase().replace(/[:*]$/, '')))?.[0];
  let hi = filled.findIndex((r, i) => i < 10 && r.filter((c) => known(c)).length >= 2);
  let fields: (keyof MaterialRow | null)[];
  if (hi < 0) {
    hi = -1;
    fields = ['name', 'qty', 'supplier', 'note'];
    warnings.push('Keine Überschriften erkannt – gelesen als Artikel, Menge, Lieferant, Notiz.');
  } else fields = filled[hi]!.map((h) => known(h) ?? null);
  const body = filled.slice(hi + 1);
  if (body.length > MATERIAL_ROWS_MAX) warnings.push(`Nur die ersten ${MATERIAL_ROWS_MAX} Zeilen übernommen.`);
  const rows = body.slice(0, MATERIAL_ROWS_MAX).flatMap((r) => {
    const v: Record<string, string> = {};
    fields.forEach((f, i) => f && (r[i] ?? '').trim() && (v[f] = (r[i] ?? '').trim()));
    if (!v.name) return [];
    const q = Number((v.qty ?? '1').replace(',', '.').replace(/[^\d.]/g, ''));
    return [{ id: randomUUID().slice(0, 8), name: v.name.slice(0, 200), group: (v.group ?? '').slice(0, 60), supplier: (v.supplier ?? '').slice(0, 120), qty: Number.isFinite(q) ? Math.max(0, Math.min(100_000, Math.round(q))) : 1, note: (v.note ?? '').slice(0, 500) }];
  });
  return { rows, warnings };
}

export async function importTable(ctx: ResourcesCtx, id: string, input: { opId: string; mode: 'append' | 'replace'; name: string; data: Uint8Array }) {
  writer(ctx);
  const res = importMaterial(readTable(input.name, input.data));
  return runOperation<MaterialImportDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'material.import', request: { id, mode: input.mode, name: input.name, size: input.data.length } }, 200, async (tx) => {
    const row = await visible(tx, ctx, id, true);
    if (!res.rows.length) throw unprocessable(res.warnings[0] ?? 'Keine Zeilen gefunden.');
    const rows = input.mode === 'replace' ? res.rows : [...row.rows, ...res.rows];
    if (rows.length > MATERIAL_ROWS_MAX) throw unprocessable(`Höchstens ${MATERIAL_ROWS_MAX} Zeilen – die Datei würde ${rows.length} ergeben.`);
    const [next] = await tx.update(materialList).set({ rows, ...(input.mode === 'replace' ? { counts: {} } : {}), updatedAt: new Date(), version: row.version + 1 }).where(eq(materialList.id, id)).returning();
    return { list: await emitChanged(tx, ctx, input.opId, next!), imported: res.rows.length, warnings: res.warnings };
  });
}

const fileBase = (r: Pick<Row, 'title'>) => r.title.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) || 'Materialliste';

export async function exportTable(ctx: ResourcesCtx, id: string, format: 'xlsx' | 'csv') {
  reader(ctx);
  const r = await visible(db, ctx, id);
  const cells: XlsxCell[][] = [['Gruppe', 'Artikel', 'Menge', 'Lieferant', 'Raus', 'Zurück', 'Defekt', 'Fehlt', 'Notiz']];
  for (const x of r.rows) {
    const c = countOf(r, x.id);
    cells.push([x.group, x.name, x.qty, x.supplier, c.out, c.back, c.broken, missingOf(c), x.note]);
  }
  if (format === 'xlsx') return { name: `${fileBase(r)}.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', data: xlsx([{ name: r.title, rows: cells, header: true, widths: [16, 36, 8, 20, 8, 8, 8, 8, 30] }]) };
  const esc = (v: XlsxCell) => {
    const s = v === null ? '' : String(v);
    const safe = /^[=+\-@\t\r]/.test(s) ? `'${s}` : s;
    return /[";\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return { name: `${fileBase(r)}.csv`, type: 'text/csv; charset=utf-8', data: new TextEncoder().encode('﻿' + cells.map((x) => x.map(esc).join(';')).join('\r\n') + '\r\n') };
}

const fmtDay = (d: string | null) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '–');

/** PDF: packing list (to tick off) or return record (out, back, broken, missing) – optionally for one supplier */
export async function pdf(ctx: ResourcesCtx, id: string, kind: 'pack' | 'return', supplier: string | null) {
  reader(ctx);
  const r = await visible(db, ctx, id);
  const [p] = await db.select({ name: schema.project.name }).from(schema.project).where(eq(schema.project.id, ctx.projectId));
  const rows = r.rows.filter((x) => !supplier || x.supplier.toLowerCase() === supplier.toLowerCase());
  const doc = new PdfDoc(`${r.title} · ${p?.name ?? ''}`);
  doc.text(`${kind === 'pack' ? 'Packliste' : 'Rücknahme'}: ${r.title}`, { size: 18, bold: true, gap: 2 });
  doc.text([p?.name, supplier ? `Lieferant: ${supplier}` : null, `Raus ${fmtDay(r.outDay)}`, `Zurück ${fmtDay(r.backDay)}`].filter(Boolean).join(' · '), { gray: true, gap: 6 });
  const x0 = doc.left;
  const groups = [...new Set(rows.map((x) => x.group))];
  if (kind === 'pack') {
    doc.row([{ text: 'Artikel', x: x0 + 3, width: 230, bold: true }, { text: 'Menge', x: x0 + 240, width: 45, bold: true }, { text: 'Lieferant', x: x0 + 290, width: 110, bold: true }, { text: 'Raus ✓', x: x0 + 405, width: 50, bold: true }, { text: 'Notiz', x: x0 + 455, width: doc.width - 458, bold: true }], { fill: [0.92, 0.92, 0.92] });
    for (const g of groups) {
      if (g) doc.row([{ text: g, x: x0 + 3, width: doc.width - 6, bold: true }], { fill: [0.85, 0.89, 0.95] });
      rows.filter((x) => x.group === g).forEach((x, i) => doc.row([{ text: x.name, x: x0 + 3, width: 230 }, { text: String(x.qty), x: x0 + 240, width: 45 }, { text: x.supplier, x: x0 + 290, width: 110, gray: true }, { text: '[   ]', x: x0 + 405, width: 50 }, { text: x.note, x: x0 + 455, width: doc.width - 458, gray: true }], i % 2 ? { fill: [0.97, 0.97, 0.97] } : {}));
    }
  } else {
    const head = ['Artikel', 'Soll', 'Raus', 'Zurück', 'Defekt', 'Fehlt'];
    const xs = [3, 250, 300, 350, 405, 460];
    doc.row(head.map((h, i) => ({ text: h, x: x0 + xs[i]!, width: i === 0 ? 240 : 48, bold: true })), { fill: [0.92, 0.92, 0.92] });
    const tot = { ...ZERO, missing: 0 };
    for (const g of groups) {
      if (g) doc.row([{ text: g, x: x0 + 3, width: doc.width - 6, bold: true }], { fill: [0.85, 0.89, 0.95] });
      rows.filter((x) => x.group === g).forEach((x, i) => {
        const c = countOf(r, x.id);
        const miss = missingOf(c);
        tot.out += c.out;
        tot.back += c.back;
        tot.broken += c.broken;
        tot.missing += miss;
        const red: [number, number, number] = [0.76, 0.25, 0.05];
        doc.row([{ text: x.name, x: x0 + 3, width: 240 }, { text: String(x.qty), x: x0 + 250, width: 48, gray: true }, { text: String(c.out), x: x0 + 300, width: 48 }, { text: String(c.back), x: x0 + 350, width: 48 }, { text: String(c.broken), x: x0 + 405, width: 48, ...(c.broken ? { rgb: red } : {}) }, { text: String(miss), x: x0 + 460, width: 48, ...(miss ? { rgb: red } : {}) }], i % 2 ? { fill: [0.97, 0.97, 0.97] } : {});
      });
    }
    doc.space(6);
    doc.text(`Summe: raus ${tot.out} · zurück ${tot.back} · defekt ${tot.broken} · fehlt ${tot.missing}`, { bold: true, gap: 24 });
    doc.need(80);
    doc.text('Übergeben / zurückgenommen am ____________   Unterschrift Verleih ______________________   Unterschrift Kunde ______________________', { size: 9, gray: true });
  }
  return { name: `${kind === 'pack' ? 'Packliste' : 'Rücknahme'} ${fileBase(r)}${supplier ? ` ${supplier}` : ''}.pdf`.slice(0, 160), data: Buffer.from(doc.bytes({ title: r.title })) };
}
