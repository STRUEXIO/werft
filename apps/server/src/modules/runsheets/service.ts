import { randomUUID } from 'node:crypto';
import { and, asc, eq } from 'drizzle-orm';
import { RUNSHEET_ROWS_MAX, type GuestNumbersDto, type RunSheetDto, type RunSheetImportDto, type RunSheetLive, type RunSheetRow } from '@werft/contracts';
import { xlsx, type XlsxCell } from '../../platform/xlsx.js';
import { exportRows, importRows, readTable } from './table.js';
import { addDays, fromMinutes, planRunSheet } from '@werft/domain';
import { forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { config } from '../../app/config.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { PdfDoc } from '../../platform/pdf.js';
import { ctxSees, type Access } from '../access/service.js';
import { touchActivity } from '../projects/repository.js';
import { guestNumbers } from '../people/seating.js';
import type { ProjectCtx } from '../tasks/service.js';

/**
 * ADR 0342: run sheets („Minutenregie“) in the events tool. Visible like their area; leads and members write and
 * run them live, guests read. The PDF and the share link show the same plan (share: see shares/service.ts).
 */
export type RunSheetCtx = ProjectCtx & { role: string; access: Access };
type Row = typeof schema.runSheet.$inferSelect;
const { runSheet } = schema;
type LiveAction = 'start' | 'next' | 'back' | 'reset';

function writer(ctx: RunSheetCtx) {
  if (ctx.role === 'guest') throw forbidden('Ablaufpläne führen Projektleitung und Mitglieder.');
}

export function toDto(r: Row, guests: GuestNumbersDto | null = null): RunSheetDto {
  return {
    id: r.id,
    projectId: r.projectId,
    areaId: r.areaId,
    eventId: r.eventId,
    guests: r.eventId ? guests : null,
    dayFrom: r.eventId ? (r.dayFrom ?? null) : null,
    dayOffset: r.dayOffset,
    title: r.title,
    day: r.day,
    start: r.start,
    timeZone: r.timeZone,
    notes: r.notes,
    rows: r.rows,
    columns: r.columns,
    live: r.live ?? null,
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    version: r.version,
  };
}

/** ADR 0352: run sheets with the guest numbers of their events */
async function dtos(q: Tx | typeof db, rows: Row[]) {
  const g = await guestNumbers(q, rows.map((r) => r.eventId).filter((x): x is string => !!x));
  return rows.map((r) => toDto(r, r.eventId ? (g.get(r.eventId) ?? null) : null));
}

/** ADR 0352: the event must be in this project and visible */
async function checkEvent(q: Tx | typeof db, ctx: RunSheetCtx, eventId: string | null | undefined) {
  if (!eventId) return;
  const [e] = await q.select({ areaId: schema.projectEvent.areaId }).from(schema.projectEvent).where(and(eq(schema.projectEvent.id, eventId), eq(schema.projectEvent.projectId, ctx.projectId)));
  if (!e || !ctxSees(ctx, e.areaId)) throw unprocessable('Diesen Termin gibt es hier nicht.', { eventId: ['unbekannt'] });
}

async function emitChanged(tx: Tx, ctx: RunSheetCtx, opId: string, r: Row, act?: { action: string }) {
  const dto = (await dtos(tx, [r]))[0]!;
  await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'runsheet.changed', actorId: ctx.actor.id, opId, entityId: r.id, payload: dto, area: r.areaId, ...(act ? { meta: { action: act.action, name: r.title } } : {}) });
  await touchActivity(tx, ctx.projectId);
  return dto;
}

export async function list(ctx: RunSheetCtx): Promise<RunSheetDto[]> {
  const rows = await db.select().from(runSheet).where(eq(runSheet.projectId, ctx.projectId)).orderBy(asc(runSheet.day), asc(runSheet.start)).limit(500);
  return dtos(db, rows.filter((r) => ctxSees(ctx, r.areaId)));
}

async function visible(q: Tx | typeof db, ctx: RunSheetCtx, id: string, lock = false) {
  const base = q.select().from(runSheet).where(and(eq(runSheet.id, id), eq(runSheet.projectId, ctx.projectId)));
  const [row] = lock ? await (base as unknown as { for: (m: 'update') => Promise<Row[]> }).for('update') : await base;
  if (!row || !ctxSees(ctx, row.areaId)) throw notFound('Diesen Ablaufplan gibt es nicht (mehr).');
  return row;
}

export async function detail(ctx: RunSheetCtx, id: string) {
  return (await dtos(db, [await visible(db, ctx, id)]))[0]!;
}

export async function create(ctx: RunSheetCtx, input: { opId: string; id?: string; title: string; day: string; start: string; areaId?: string | null; eventId?: string | null; rows?: RunSheetRow[] }) {
  writer(ctx);
  return runOperation<RunSheetDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'runsheet.create', request: { projectId: ctx.projectId, ...input } }, 201, async (tx) => {
    const areaId = input.areaId ?? null;
    if (areaId) {
      const [a] = await tx.select({ id: schema.area.id }).from(schema.area).where(and(eq(schema.area.id, areaId), eq(schema.area.projectId, ctx.projectId)));
      if (!a || !ctxSees(ctx, areaId)) throw unprocessable('Diesen Bereich gibt es hier nicht.', { areaId: ['unbekannt'] });
    }
    await checkEvent(tx, ctx, input.eventId);
    const [row] = await tx
      .insert(runSheet)
      .values({ id: input.id ?? randomUUID(), workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId, eventId: input.eventId ?? null, title: input.title, day: input.day, start: input.start, timeZone: config.timeZone, rows: input.rows ?? [], createdBy: ctx.actor.id })
      .onConflictDoNothing()
      .returning();
    if (!row) throw unprocessable('Diese Kennung ist schon vergeben.');
    return emitChanged(tx, ctx, input.opId, row, { action: 'runsheet-created' });
  });
}

/**
 * ADR 0354: copy a plan for another day – same event, rows and columns, no live state. A plan that follows its event
 * from the first day keeps doing so one day later (day n + 1); otherwise the copy only moves along with the event.
 */
export async function copy(ctx: RunSheetCtx, id: string, input: { opId: string; id?: string; day?: string }) {
  writer(ctx);
  return runOperation<RunSheetDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'runsheet.copy', request: { id, ...input } }, 201, async (tx) => {
    const src = await visible(tx, ctx, id);
    const day = input.day ?? addDays(src.day, 1);
    const relative = src.eventId && src.dayFrom === 'start' && !input.day;
    const base = src.title.replace(/\s*\(Vorlage für jeden Tag\)\s*$/, '').replace(/\s*·\s*Tag \d+$/, '');
    const title = relative ? `${base} · Tag ${src.dayOffset + 2}` : base;
    const [row] = await tx
      .insert(runSheet)
      .values({ id: input.id ?? randomUUID(), workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId: src.areaId, eventId: src.eventId, dayFrom: relative ? 'start' : null, dayOffset: relative ? src.dayOffset + 1 : 0, title: title.slice(0, 200), day, start: src.start, timeZone: src.timeZone, notes: src.notes, rows: src.rows, columns: src.columns, createdBy: ctx.actor.id })
      .onConflictDoNothing()
      .returning();
    if (!row) throw unprocessable('Diese Kennung ist schon vergeben.');
    return emitChanged(tx, ctx, input.opId, row, { action: 'runsheet-created' });
  });
}

export async function update(ctx: RunSheetCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<Pick<Row, 'title' | 'day' | 'start' | 'timeZone' | 'notes' | 'rows' | 'columns' | 'eventId'>> }) {
  writer(ctx);
  return runOperation<RunSheetDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'runsheet.update', request: { id, ...input } }, 200, async (tx) => {
    const row = await visible(tx, ctx, id, true);
    if (row.version !== input.expectedVersion) throw versionConflict((await dtos(tx, [row]))[0]);
    if (input.patch.eventId) await checkEvent(tx, ctx, input.patch.eventId);
    // ADR 0354: a day or event set by hand ends the template's relation to the event
    const own = (input.patch.day !== undefined && input.patch.day !== row.day) || (input.patch.eventId !== undefined && input.patch.eventId !== row.eventId) ? { dayFrom: null } : {};
    const [next] = await tx.update(runSheet).set({ ...input.patch, ...own, updatedAt: new Date(), version: row.version + 1 }).where(eq(runSheet.id, id)).returning();
    return emitChanged(tx, ctx, input.opId, next!);
  });
}

/**
 * ADR 0346: import a table (Excel/CSV) – append or replace. Own columns are matched by name; new ones are added.
 * Replacing ends a live run (its rows are gone). A first time in the file becomes the start of an empty sheet.
 */
export async function importTable(ctx: RunSheetCtx, id: string, input: { opId: string; mode: 'append' | 'replace'; name: string; data: Uint8Array }) {
  writer(ctx);
  const table = readTable(input.name, input.data);
  return runOperation<RunSheetImportDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'runsheet.import', request: { id, mode: input.mode, name: input.name, size: input.data.length } }, 200, async (tx) => {
    const row = await visible(tx, ctx, id, true);
    const res = importRows(table, row.columns, () => randomUUID().slice(0, 8));
    if (!res.rows.length) throw unprocessable(res.warnings[0] ?? 'Keine Zeilen gefunden.');
    const rows = input.mode === 'replace' ? res.rows : [...row.rows, ...res.rows];
    if (rows.length > RUNSHEET_ROWS_MAX) throw unprocessable(`Höchstens ${RUNSHEET_ROWS_MAX} Zeilen – die Datei würde ${rows.length} ergeben.`);
    const start = (input.mode === 'replace' || !row.rows.length) && res.start ? res.start : row.start;
    const [next] = await tx
      .update(runSheet)
      .set({ rows, columns: res.columns, start, ...(input.mode === 'replace' ? { live: null } : {}), updatedAt: new Date(), version: row.version + 1 })
      .where(eq(runSheet.id, id))
      .returning();
    const sheet = await emitChanged(tx, ctx, input.opId, next!);
    return { sheet, imported: res.rows.length, mapping: res.mapping, warnings: res.warnings };
  });
}

export async function exportTable(ctx: RunSheetCtx, id: string, format: 'xlsx' | 'csv') {
  const row = await visible(db, ctx, id);
  return tableFile(row, format);
}
export function tableFile(row: Pick<Row, 'title' | 'day' | 'start' | 'rows' | 'columns'>, format: 'xlsx' | 'csv') {
  const cells = exportRows(row.rows, row.columns, row.start);
  const base = fileName(row).replace(/\.pdf$/, '');
  if (format === 'xlsx') return { name: `${base}.xlsx`, type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', data: xlsx([{ name: row.title, rows: cells, header: true, widths: [11, 8, 8, 10, 6, 40, 18, 18, 36, ...row.columns.map(() => 18)] }]) };
  const esc = (v: XlsxCell) => {
    const x = v === null ? '' : String(v);
    const safe = /^[=+\-@\t\r]/.test(x) ? `'${x}` : x;
    return /[";\n]/.test(safe) ? `"${safe.replace(/"/g, '""')}"` : safe;
  };
  return { name: `${base}.csv`, type: 'text/csv; charset=utf-8', data: new TextEncoder().encode('\ufeff' + cells.map((r) => r.map(esc).join(';')).join('\r\n') + '\r\n') };
}

/** Items in order (sections carry no time and are skipped when running) */
const itemsOf = (rows: RunSheetRow[]) => rows.filter((r) => r.kind === 'item');

/**
 * Live on the day. `from` is the row the caller saw running: a second „next“ for the same row (two devices) changes
 * nothing. Times come from the server clock. Does not change `version`.
 */
export async function live(ctx: RunSheetCtx, id: string, input: { opId: string; action: LiveAction; from: string | null }) {
  writer(ctx);
  return runOperation<RunSheetDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'runsheet.live', request: { id, ...input } }, 200, async (tx) => {
    const row = await visible(tx, ctx, id, true);
    const items = itemsOf(row.rows);
    const now = new Date().toISOString();
    const cur = row.live;
    let next: RunSheetLive | null = cur;
    if (input.action === 'reset') next = null;
    else if (input.action === 'start') {
      if (!items.length) throw unprocessable('Der Ablaufplan hat noch keine Programmpunkte.');
      if (!cur || cur.finishedAt) next = { currentId: items[0]!.id, startedAt: now, log: [{ rowId: items[0]!.id, at: now }], finishedAt: null };
    } else if (cur && !cur.finishedAt && cur.currentId === input.from) {
      const i = items.findIndex((r) => r.id === cur.currentId);
      if (input.action === 'next') {
        const n = i >= 0 ? items[i + 1] : undefined;
        next = n ? { currentId: n.id, startedAt: now, log: [...cur.log, { rowId: n.id, at: now }], finishedAt: null } : { ...cur, currentId: null, startedAt: null, finishedAt: now };
      } else if (cur.log.length > 1) {
        // back: undo the last step – the previous item runs again since its recorded start
        const log = cur.log.slice(0, -1);
        const last = log[log.length - 1]!;
        next = { currentId: last.rowId, startedAt: last.at, log, finishedAt: null };
      }
    } else if (cur?.finishedAt && input.action === 'back' && input.from === null && cur.log.length) {
      const last = cur.log[cur.log.length - 1]!;
      next = { currentId: last.rowId, startedAt: last.at, log: cur.log, finishedAt: null };
    }
    if (next === cur) return (await dtos(tx, [row]))[0]!;
    const [saved] = await tx.update(runSheet).set({ live: next }).where(eq(runSheet.id, id)).returning();
    return emitChanged(tx, ctx, input.opId, saved!, input.action === 'start' ? { action: 'runsheet-started' } : undefined);
  });
}

export async function remove(ctx: RunSheetCtx, id: string, opId: string) {
  writer(ctx);
  return runOperation<{ id: string }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'runsheet.remove', request: { id } }, 200, async (tx) => {
    const row = await visible(tx, ctx, id, true);
    await tx.delete(runSheet).where(eq(runSheet.id, id));
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'runsheet.removed', actorId: ctx.actor.id, opId, entityId: id, payload: { id }, area: row.areaId });
    return { id };
  });
}

const fmtDay = (d: string) => new Intl.DateTimeFormat('de-DE', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone: 'UTC' }).format(new Date(`${d}T12:00:00Z`));
const clock = (m: number) => `${fromMinutes(m)}${m >= 1440 ? ' (+1)' : ''}`;

/** The run sheet as PDF – columns time, duration, item (with cue), who, place; sections as bands */
export function renderPdf(r: Pick<Row, 'title' | 'day' | 'start' | 'timeZone' | 'notes' | 'rows' | 'live' | 'columns'>, project: string, who: string | null = null, guests: GuestNumbersDto | null = null): Buffer {
  const plan = planRunSheet(r.start, r.rows);
  const doc = new PdfDoc(`${r.title} · ${project}`);
  doc.text(r.title, { size: 18, bold: true, gap: 2 });
  doc.text(`${fmtDay(r.day)} · ${clock(plan.start)}–${clock(plan.end)} Uhr`, { gray: true, gap: 2 });
  if (who) doc.text(`Hervorgehoben: ${who}`, { size: 9, gray: true });
  if (guests && guests.persons > 0) doc.text(guestLine(guests), { size: 10, gap: 2 });
  if (r.notes.trim()) doc.text(r.notes, { size: 10, gap: 2 });
  doc.space(6);
  const x0 = doc.left;
  const col = { time: x0 + 3, dur: x0 + 72, title: x0 + 108, who: x0 + 318, place: x0 + 420 };
  const widths = { time: 66, dur: 34, title: 205, who: 98, place: doc.width - (col.place - x0) - 3 };
  doc.row(
    [
      { text: 'Zeit', x: col.time, width: widths.time, bold: true },
      { text: 'Dauer', x: col.dur, width: widths.dur, bold: true },
      { text: 'Programmpunkt', x: col.title, width: widths.title, bold: true },
      { text: 'Wer', x: col.who, width: widths.who, bold: true },
      { text: 'Ort', x: col.place, width: widths.place, bold: true },
    ],
    { fill: [0.92, 0.92, 0.92] },
  );
  const byId = new Map(plan.rows.map((p) => [p.id, p]));
  r.rows.forEach((row, i) => {
    const p = byId.get(row.id)!;
    if (row.kind === 'section') {
      doc.space(4);
      doc.row([{ text: row.title || 'Abschnitt', x: col.time, width: doc.width - 6, bold: true }], { size: 10, fill: [0.85, 0.89, 0.95] });
      return;
    }
    const mine = !!who && row.who.trim().toLowerCase() === who.trim().toLowerCase();
    const zebra: [number, number, number] | undefined = mine ? [1, 0.95, 0.8] : i % 2 ? [0.97, 0.97, 0.97] : undefined;
    const extras = (r.columns ?? []).filter((c) => row.extra?.[c.id]).map((c) => `${c.name}: ${row.extra[c.id]}`);
    const title = [row.title || '–', row.cue ? `» ${row.cue}` : '', ...extras].filter(Boolean).join('\n');
    doc.row(
      [
        { text: `${clock(p.start!)}${row.fixed ? ' fest' : ''}`, x: col.time, width: widths.time, bold: true, ...(p.overlap ? { rgb: [0.76, 0.25, 0.05] as [number, number, number] } : {}) },
        { text: `${row.minutes} min`, x: col.dur, width: widths.dur, gray: true },
        { text: title, x: col.title, width: widths.title },
        { text: row.who, x: col.who, width: widths.who },
        { text: row.place, x: col.place, width: widths.place, gray: true },
      ],
      zebra ? { fill: zebra } : {},
    );
  });
  return Buffer.from(doc.bytes({ title: r.title }));
}

/** ADR 0352: one line for catering and service – “Guests: 84 (including 6 children) · Menu: Meat 40, Fish 20 ·...” */
export function guestLine(g: GuestNumbersDto): string {
  const parts = [`Gäste: ${g.persons}${g.children ? ` (davon ${g.children} ${g.children === 1 ? 'Kind' : 'Kinder'})` : ''}`];
  if (g.choices.length) parts.push(`${g.choiceLabel}: ${g.choices.map((c) => `${c.label} ${c.n}`).join(', ')}`);
  for (const c of g.checks) parts.push(`${c.name}: ${c.n}`);
  if (g.withNotes) parts.push(`${g.withNotes} mit Hinweisen (Gästeliste)`);
  return parts.join(' · ');
}

export async function pdf(ctx: RunSheetCtx, id: string, who: string | null) {
  const row = await visible(db, ctx, id);
  const [p] = await db.select({ name: schema.project.name }).from(schema.project).where(eq(schema.project.id, ctx.projectId));
  const guests = row.eventId ? ((await guestNumbers(db, [row.eventId])).get(row.eventId) ?? null) : null;
  return { name: fileName(row), data: renderPdf(row, p?.name ?? '', who, guests) };
}

export const fileName = (row: Pick<Row, 'title' | 'day'>) => `${row.title} ${row.day}`.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) + '.pdf';
