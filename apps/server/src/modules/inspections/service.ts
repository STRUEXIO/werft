import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import sharp from 'sharp';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { InspectionDto, InspectionSection, InspectionTemplate } from '@werft/contracts';
import { forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { config } from '../../app/config.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import * as files from '../../platform/files.js';
import { PdfDoc, type PdfImage } from '../../platform/pdf.js';
import { ctxSees, type Access } from '../access/service.js';
import { insertStored } from '../attachments/service.js';
import { checkFolder, insertGeneratedFile } from '../files/service.js';
import { touchActivity } from '../projects/repository.js';
import { insertTask, type ProjectCtx } from '../tasks/service.js';
import { todayIn } from '@werft/domain';
import { fromTemplate } from './templates.js';

/**
 * ADR 0339: on-site inspection protocols in the files tool. Visible like the folder they belong to; leads and members
 * write, guests read. Signing seals the protocol: no change afterwards, the PDF is a normal file (with versions), defects
 * can become tasks with copies of their photos. Photos and signature images are stored through platform/files.
 */
export type InspectionCtx = ProjectCtx & { role: string; access: Access };
type Row = typeof schema.inspection.$inferSelect;
type PhotoRow = typeof schema.inspectionPhoto.$inferSelect;
const { inspection, inspectionPhoto } = schema;
const MAX_PHOTOS = 300;
const STATE_WORD = { ok: 'In Ordnung', defect: 'Mangel', na: 'Entfällt' } as const;

function writer(ctx: InspectionCtx) {
  if (ctx.role === 'guest') throw forbidden('Protokolle führen Projektleitung und Mitglieder.');
}

function counts(sections: InspectionSection[]) {
  const c = { ok: 0, defect: 0, na: 0, open: 0 };
  for (const s of sections) for (const i of s.items) c[i.state ?? 'open']++;
  return c;
}

function toDto(r: Row, photos: PhotoRow[]): InspectionDto {
  return {
    id: r.id,
    projectId: r.projectId,
    areaId: r.areaId,
    folderId: r.folderId,
    title: r.title,
    template: r.template,
    place: r.place,
    date: r.date,
    notes: r.notes,
    sections: r.sections,
    parties: r.parties,
    photos: photos.filter((p) => p.kind === 'photo').map((p) => ({ id: p.id, width: p.width, height: p.height })),
    state: r.state,
    signatures: r.signatures.map(({ partyId, role, name, signedAt }) => ({ partyId, role, name, signedAt })),
    fileId: r.fileId,
    taskIds: r.taskIds,
    counts: counts(r.sections),
    createdBy: r.createdBy,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    signedAt: r.signedAt?.toISOString() ?? null,
    version: r.version,
  };
}

const photosOf = (q: Tx | typeof db, ids: string[]) => (ids.length ? q.select().from(inspectionPhoto).where(inArray(inspectionPhoto.inspectionId, ids)) : Promise.resolve([] as PhotoRow[]));

async function dtoOf(q: Tx | typeof db, r: Row) {
  return toDto(r, await photosOf(q, [r.id]));
}

async function emitChanged(tx: Tx, ctx: InspectionCtx, opId: string, r: Row, act?: { action: string }) {
  const dto = await dtoOf(tx, r);
  await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'inspection.changed', actorId: ctx.actor.id, opId, entityId: r.id, payload: dto, area: r.areaId, ...(act ? { meta: { action: act.action, name: r.title } } : {}) });
  await touchActivity(tx, ctx.projectId);
  return dto;
}

export async function list(ctx: InspectionCtx): Promise<InspectionDto[]> {
  const rows = (await db.select().from(inspection).where(eq(inspection.projectId, ctx.projectId)).orderBy(desc(inspection.updatedAt)).limit(500)).filter((r) => ctxSees(ctx, r.areaId));
  const photos = await photosOf(db, rows.map((r) => r.id));
  return rows.map((r) => toDto(r, photos.filter((p) => p.inspectionId === r.id)));
}

async function visible(q: Tx | typeof db, ctx: InspectionCtx, id: string, lock = false) {
  const base = q.select().from(inspection).where(and(eq(inspection.id, id), eq(inspection.projectId, ctx.projectId)));
  const [row] = lock ? await (base as unknown as { for: (m: 'update') => Promise<Row[]> }).for('update') : await base;
  if (!row || !ctxSees(ctx, row.areaId)) throw notFound('Dieses Protokoll gibt es nicht (mehr).');
  return row;
}

export async function detail(ctx: InspectionCtx, id: string) {
  return dtoOf(db, await visible(db, ctx, id));
}

export async function create(ctx: InspectionCtx, input: { opId: string; id?: string; title: string; template: InspectionTemplate; folderId: string | null }) {
  writer(ctx);
  return runOperation<InspectionDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'inspection.create', request: { projectId: ctx.projectId, ...input } }, 201, async (tx) => {
    const folder = await checkFolder(tx, ctx, input.folderId);
    const { sections, parties } = fromTemplate(input.template);
    const [row] = await tx
      .insert(inspection)
      .values({ id: input.id ?? randomUUID(), workspaceId: ctx.workspaceId, projectId: ctx.projectId, areaId: folder?.areaId ?? null, folderId: input.folderId, title: input.title, template: input.template, date: todayIn(config.timeZone), sections, parties, createdBy: ctx.actor.id })
      .onConflictDoNothing()
      .returning();
    if (!row) throw unprocessable('Diese Kennung ist schon vergeben.');
    return emitChanged(tx, ctx, input.opId, row, { action: 'inspection-created' });
  });
}

function checkSections(sections: InspectionSection[], photoIds: Set<string>) {
  const ids = new Set<string>();
  for (const s of sections) {
    if (ids.has(s.id)) throw unprocessable('Abschnitte doppelt.', { sections: [s.id] });
    ids.add(s.id);
    for (const i of s.items) {
      if (ids.has(i.id)) throw unprocessable('Prüfpunkte doppelt.', { sections: [i.id] });
      ids.add(i.id);
      for (const p of i.photos) if (!photoIds.has(p)) throw unprocessable('Dieses Foto gehört nicht zum Protokoll.', { photos: [p] });
    }
  }
}

export async function update(ctx: InspectionCtx, id: string, input: { opId: string; expectedVersion: number; patch: Partial<Pick<Row, 'title' | 'place' | 'date' | 'notes' | 'sections' | 'parties'>> }) {
  writer(ctx);
  return runOperation<InspectionDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'inspection.update', request: { id, ...input } }, 200, async (tx) => {
    const row = await visible(tx, ctx, id, true);
    if (row.state !== 'draft') throw unprocessable('Unterschriebene Protokolle lassen sich nicht mehr ändern.');
    if (row.version !== input.expectedVersion) throw versionConflict(await dtoOf(tx, row));
    const p = input.patch;
    if (p.sections) {
      const own = await tx.select({ id: inspectionPhoto.id }).from(inspectionPhoto).where(and(eq(inspectionPhoto.inspectionId, id), eq(inspectionPhoto.kind, 'photo')));
      checkSections(p.sections, new Set(own.map((x) => x.id)));
    }
    if (p.parties && new Set(p.parties.map((x) => x.id)).size !== p.parties.length) throw unprocessable('Beteiligte doppelt.', { parties: ['doppelt'] });
    const [next] = await tx.update(inspection).set({ ...p, updatedAt: new Date(), version: row.version + 1 }).where(eq(inspection.id, id)).returning();
    return emitChanged(tx, ctx, input.opId, next!);
  });
}

/** Normalised JPEG (EXIF rotation applied, at most `max` px) */
async function jpeg(input: Buffer, max: number, flatten = false) {
  let img = sharp(input, { failOn: 'error', limitInputPixels: 80_000_000 }).rotate();
  if (flatten) img = img.flatten({ background: '#ffffff' });
  const { data, info } = await img.resize({ width: max, height: max, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80, mozjpeg: true }).toBuffer({ resolveWithObject: true });
  return { data, width: info.width, height: info.height };
}

export async function addPhoto(ctx: InspectionCtx, id: string, opId: string, upload: files.Upload) {
  writer(ctx);
  const key = `${ctx.workspaceId}/${randomUUID()}`;
  let stored = false;
  try {
    const pre = await visible(db, ctx, id);
    if (pre.state !== 'draft') throw unprocessable('Unterschriebene Protokolle lassen sich nicht mehr ändern.');
    let img;
    try {
      img = await jpeg(await readFile(upload.tmpPath), 1600);
    } catch {
      throw unprocessable('Das ist kein Bild, das Werft lesen kann (JPEG, PNG, WebP, HEIC).');
    }
    const meta = await files.storeBuffer(img.data, key);
    stored = true;
    const r = await runOperation<{ id: string; width: number; height: number }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'inspection.photo', request: { id, sha256: upload.sha256 } }, 201, async (tx) => {
      const row = await visible(tx, ctx, id, true);
      if (row.state !== 'draft') throw unprocessable('Unterschriebene Protokolle lassen sich nicht mehr ändern.');
      const n = await tx.select({ id: inspectionPhoto.id }).from(inspectionPhoto).where(eq(inspectionPhoto.inspectionId, id));
      if (n.length >= MAX_PHOTOS) throw unprocessable(`Höchstens ${MAX_PHOTOS} Fotos je Protokoll.`);
      const photoId = randomUUID();
      await tx.insert(inspectionPhoto).values({ id: photoId, inspectionId: id, projectId: ctx.projectId, kind: 'photo', storageKey: key, size: meta.size, sha256: meta.sha256, width: img.width, height: img.height, createdBy: ctx.actor.id });
      return { id: photoId, width: img.width, height: img.height };
    });
    if (r.replayed) await files.remove(key);
    return r;
  } catch (err) {
    if (stored) await files.remove(key).catch(() => {});
    throw err;
  } finally {
    await files.discard(upload.tmpPath).catch(() => {});
  }
}

/** Photo or signature for display; `thumb` = 320 px */
export async function photo(ctx: InspectionCtx, id: string, photoId: string, thumb: boolean) {
  await visible(db, ctx, id);
  const [p] = await db.select().from(inspectionPhoto).where(and(eq(inspectionPhoto.id, photoId), eq(inspectionPhoto.inspectionId, id)));
  if (!p) throw notFound();
  const data = await files.readAll(p.storageKey);
  return thumb ? await sharp(data).resize({ width: 320, height: 320, fit: 'inside' }).jpeg({ quality: 70 }).toBuffer() : data;
}

export async function remove(ctx: InspectionCtx, id: string, opId: string) {
  writer(ctx);
  const r = await runOperation<{ id: string; keys: string[] }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'inspection.remove', request: { id } }, 200, async (tx) => {
    const row = await visible(tx, ctx, id, true);
    if (row.state !== 'draft') throw unprocessable('Unterschriebene Protokolle bleiben erhalten – die PDF-Datei liegt in der Ablage.');
    const keys = (await tx.select({ k: inspectionPhoto.storageKey }).from(inspectionPhoto).where(eq(inspectionPhoto.inspectionId, id))).map((x) => x.k);
    await tx.delete(inspection).where(eq(inspection.id, id));
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'inspection.removed', actorId: ctx.actor.id, opId, entityId: id, payload: { id }, area: row.areaId });
    return { id, keys };
  });
  if (!r.replayed) for (const k of r.body.keys) await files.remove(k).catch(() => {});
  return { status: r.status, body: { id }, replayed: r.replayed };
}

const fmtDay = (d: string | null) => (d ? `${d.slice(8, 10)}.${d.slice(5, 7)}.${d.slice(0, 4)}` : '');
const fmtTime = (d: Date) => new Intl.DateTimeFormat('de-DE', { dateStyle: 'medium', timeStyle: 'short', timeZone: config.timeZone }).format(d);

/** The PDF of a protocol – photos at most 900 px so a long protocol stays small */
async function renderPdf(row: Row, photos: PhotoRow[], sigs: { role: string; name: string; at: Date; image: PdfImage }[]) {
  const doc = new PdfDoc(`${row.title} · ${fmtDay(row.date)}`);
  doc.text(row.title, { size: 18, bold: true, gap: 2 });
  doc.text([row.place, fmtDay(row.date)].filter(Boolean).join(' · '), { gray: true, gap: 6 });
  for (const p of row.parties) doc.text(`${p.role}: ${p.name || '–'}`, { size: 10 });
  const c = counts(row.sections);
  doc.space(4);
  doc.text(`${c.ok} in Ordnung · ${c.defect} ${c.defect === 1 ? 'Mangel' : 'Mängel'} · ${c.na} entfällt${c.open ? ` · ${c.open} ohne Angabe` : ''}`, { bold: true, gap: 4 });
  if (row.notes.trim()) doc.text(row.notes, { size: 10, gap: 4 });
  const byId = new Map(photos.map((p) => [p.id, p]));
  const cache = new Map<string, PdfImage>();
  const image = async (id: string) => {
    if (!cache.has(id)) {
      const p = byId.get(id);
      if (!p) return null;
      const j = await jpeg(await files.readAll(p.storageKey), 900);
      cache.set(id, { jpeg: j.data, width: j.width, height: j.height });
    }
    return cache.get(id)!;
  };
  const indent = doc.left + 78;
  for (const s of row.sections) {
    doc.rule(5);
    doc.need(40);
    doc.text(s.title, { size: 12, bold: true, gap: 3 });
    for (const item of s.items) {
      doc.need(28);
      const y0 = doc.y - 10 * 1.3;
      const color: [number, number, number] = item.state === 'defect' ? [0.76, 0.25, 0.05] : item.state === 'ok' ? [0.08, 0.5, 0.24] : [0.45, 0.45, 0.45];
      doc.label(item.state ? STATE_WORD[item.state] : 'Ohne Angabe', doc.left, 9, true, color, y0);
      doc.text(item.text, { x: indent, size: 10 });
      if (item.note.trim()) doc.text(item.note, { x: indent, size: 9, gray: true });
      const imgs = (await Promise.all(item.photos.map(image))).filter((x): x is PdfImage => !!x);
      if (imgs.length) (doc.space(2), doc.imageRow(imgs, 130, 98, indent));
      doc.space(3);
    }
  }
  doc.rule(8);
  // keep the heading with the first signature
  doc.need(150);
  doc.text('Unterschriften', { size: 12, bold: true, gap: 6 });
  for (const sig of sigs) {
    doc.need(110);
    doc.image(sig.image, doc.left, 220, 80);
    doc.text(`${sig.role}: ${sig.name}`, { size: 10, bold: true });
    doc.text(`Unterschrieben am ${fmtTime(sig.at)}`, { size: 9, gray: true, gap: 8 });
  }
  return Buffer.from(doc.bytes({ title: row.title }));
}

const fileName = (row: Row) => `${row.title} ${row.date ?? ''}`.replace(/[\\/:*?"<>|]+/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 150) + '.pdf';

export async function sign(ctx: InspectionCtx, id: string, input: { opId: string; expectedVersion: number; signatures: { partyId: string; image: string }[]; defectListId: string | null }) {
  writer(ctx);
  const op = { scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'inspection.sign', request: { id, expectedVersion: input.expectedVersion, parties: input.signatures.map((s) => s.partyId), defectListId: input.defectListId } };
  // a repeated request (same opId) gets the stored answer – checks that fail only run inside the operation
  const refuse = (err: Error) => runOperation<InspectionDto>(op, 200, async () => Promise.reject(err));
  const pre = await visible(db, ctx, id);
  if (pre.state !== 'draft') return refuse(unprocessable('Dieses Protokoll ist schon unterschrieben.'));
  if (pre.version !== input.expectedVersion) return refuse(versionConflict(await dtoOf(db, pre)));
  if (new Set(input.signatures.map((s) => s.partyId)).size !== input.signatures.length) throw unprocessable('Je Beteiligten nur eine Unterschrift.');
  const now = new Date();
  const sigs = input.signatures.map((s) => {
    const party = pre.parties.find((p) => p.id === s.partyId);
    if (!party) throw unprocessable('Diese Beteiligte gibt es im Protokoll nicht.', { signatures: [s.partyId] });
    if (!party.name.trim()) throw unprocessable(`Bitte den Namen für „${party.role}“ eintragen, bevor unterschrieben wird.`, { parties: [party.id] });
    return { party, image: s.image };
  });
  const stored: string[] = [];
  try {
    const sealed: { party: (typeof sigs)[number]['party']; image: string; key: string; meta: { size: number; sha256: string }; img: { data: Buffer; width: number; height: number } }[] = [];
    for (const s of sigs) {
      let img;
      try {
        img = await jpeg(Buffer.from(s.image.slice(s.image.indexOf(',') + 1), 'base64'), 900, true);
      } catch {
        throw unprocessable('Die Unterschrift ließ sich nicht lesen – bitte noch einmal unterschreiben.');
      }
      const key = `${ctx.workspaceId}/${randomUUID()}`;
      const meta = await files.storeBuffer(img.data, key);
      stored.push(key);
      sealed.push({ ...s, key, meta, img });
    }
    const photos = await photosOf(db, [id]);
    const pdf = await renderPdf(pre, photos, sealed.map((s) => ({ role: s.party.role, name: s.party.name, at: now, image: { jpeg: s.img.data, width: s.img.width, height: s.img.height } })));
    const versionId = randomUUID();
    const pdfKey = `${ctx.workspaceId}/${versionId}`;
    const pdfMeta = await files.storeBuffer(pdf, pdfKey);
    stored.push(pdfKey);
    // defects: copies of their photos become attachments of the new tasks
    const defects = input.defectListId ? pre.sections.flatMap((s) => s.items.filter((i) => i.state === 'defect').map((i) => ({ s, i }))) : [];
    const copies = new Map<string, { key: string; size: number; sha256: string }>();
    for (const { i } of defects)
      for (const pid of i.photos) {
        const p = photos.find((x) => x.id === pid);
        if (!p || copies.has(pid)) continue;
        const key = `${ctx.workspaceId}/${randomUUID()}`;
        if (await files.copy(p.storageKey, key)) (copies.set(pid, { key, size: p.size, sha256: p.sha256 }), stored.push(key));
      }
    const r = await runOperation<InspectionDto>(op, 200, async (tx) => {
      const row = await visible(tx, ctx, id, true);
      if (row.state !== 'draft') throw unprocessable('Dieses Protokoll ist schon unterschrieben.');
      if (row.version !== input.expectedVersion) throw versionConflict(await dtoOf(tx, row));
      const signatures = [];
      for (const s of sealed) {
        const photoId = randomUUID();
        await tx.insert(inspectionPhoto).values({ id: photoId, inspectionId: id, projectId: ctx.projectId, kind: 'signature', storageKey: s.key, size: s.meta.size, sha256: s.meta.sha256, width: s.img.width, height: s.img.height, createdBy: ctx.actor.id });
        signatures.push({ partyId: s.party.id, role: s.party.role, name: s.party.name, photoId, signedAt: now.toISOString() });
      }
      const file = await insertGeneratedFile(tx, ctx, input.opId, row.folderId, { versionId, name: fileName(row), mime: 'application/pdf', size: pdfMeta.size, sha256: pdfMeta.sha256, storageKey: pdfKey }, { excerpt: 'Unterschriebenes Protokoll' });
      const taskIds: string[] = [];
      for (const { s, i } of defects) {
        const description = [`${s.title}: ${i.text}`, i.note.trim(), `Aus dem Protokoll „${row.title}“ vom ${fmtDay(row.date)} (Datei „${file.name}“).`].filter(Boolean).join('\n\n');
        const task = await insertTask(tx, ctx, input.opId, { origin: 'content', title: `Mangel: ${i.text}`.slice(0, 500), listId: input.defectListId!, description });
        taskIds.push(task.id);
        let n = 0;
        for (const pid of i.photos) {
          const copy = copies.get(pid);
          if (copy) await insertStored(tx, ctx, input.opId, { id: task.id, title: task.title }, { id: randomUUID(), name: `Foto ${++n}.jpg`, mime: 'image/jpeg', size: copy.size, sha256: copy.sha256, storageKey: copy.key });
        }
      }
      const [next] = await tx.update(inspection).set({ state: 'signed', signatures, fileId: file.id, taskIds, signedAt: now, signedBy: ctx.actor.id, updatedAt: now, version: row.version + 1 }).where(eq(inspection.id, id)).returning();
      return emitChanged(tx, ctx, input.opId, next!, { action: 'inspection-signed' });
    });
    if (r.replayed) for (const k of stored) await files.remove(k).catch(() => {});
    return r;
  } catch (err) {
    for (const k of stored) await files.remove(k).catch(() => {});
    throw err;
  }
}
