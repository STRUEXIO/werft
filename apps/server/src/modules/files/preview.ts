import { randomUUID } from 'node:crypto';
import { and, eq, lt } from 'drizzle-orm';
import type { FilePreviewDto } from '@werft/contracts';
import { notFound } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import * as storage from '../../platform/files.js';
import { converter, maxBytes, officeExt, sheetNames, toPdf } from '../../platform/office.js';
import * as repo from './repository.js';

/**
 * ADR 0130 (Nachprüfung 0.111 U06): PDF-Vorschau je Office-Fassung. Erzeugt nacheinander in einer eigenen Warteschlange
 * (blockiert keine anderen Aufträge), gespeichert als eigener Blob; das Original bleibt unverändert und herunterladbar.
 */
const { file, fileVersion, filePreview } = schema;
const queue: string[] = [];
let running = false;

const dto = (r: typeof filePreview.$inferSelect | undefined, versionId: string): FilePreviewDto =>
  r ? { versionId, state: r.state, reason: r.reason ?? null, pages: r.pages ?? null, sheets: r.sheets ?? null } : { versionId, state: 'none', reason: null, pages: null, sheets: null };

async function versionOf(projectId: string, fileId: string, versionId?: string) {
  const f = await repo.getFile(db, projectId, fileId);
  if (!f) throw notFound();
  const [v] = await db.select().from(fileVersion).where(and(eq(fileVersion.fileId, fileId), eq(fileVersion.id, versionId ?? f.currentVersionId ?? '00000000-0000-0000-0000-000000000000')));
  if (!v) throw notFound();
  return { f, v };
}

/** Stand der Vorschau; bei Office-Dateien ohne Vorschau wird sie jetzt angestoßen (auch für ältere Fassungen) */
export async function previewOf(projectId: string, fileId: string, versionId?: string): Promise<FilePreviewDto> {
  const { f, v } = await versionOf(projectId, fileId, versionId);
  if (!officeExt(f.name)) return dto(undefined, v.id);
  let [r] = await db.select().from(filePreview).where(eq(filePreview.versionId, v.id));
  if (!r) {
    [r] = await db.insert(filePreview).values({ versionId: v.id, projectId, state: 'pending' }).onConflictDoNothing().returning();
    schedule(v.id);
  } else if (r.state === 'pending' && r.updatedAt.getTime() < Date.now() - 10 * 60_000) schedule(v.id);
  return dto(r ?? (await db.select().from(filePreview).where(eq(filePreview.versionId, v.id)))[0], v.id);
}

/** Nach dem Hochladen: Vorschau gleich vorbereiten */
export async function afterUpload(projectId: string, versionId: string, name: string) {
  if (!officeExt(name)) return;
  await db.insert(filePreview).values({ versionId, projectId, state: 'pending' }).onConflictDoNothing();
  schedule(versionId);
}

/** Erneut versuchen (z. B. nach Zeitüberschreitung) */
export async function retry(projectId: string, fileId: string, versionId?: string): Promise<FilePreviewDto> {
  const { v } = await versionOf(projectId, fileId, versionId);
  await db.update(filePreview).set({ state: 'pending', reason: null, updatedAt: new Date() }).where(and(eq(filePreview.versionId, v.id), eq(filePreview.state, 'failed')));
  schedule(v.id);
  return previewOf(projectId, fileId, v.id);
}

export async function pdfOf(projectId: string, fileId: string, versionId?: string) {
  const { f, v } = await versionOf(projectId, fileId, versionId);
  const [r] = await db.select().from(filePreview).where(eq(filePreview.versionId, v.id));
  if (!r || r.state !== 'ready' || !r.storageKey) throw notFound();
  return { name: f.name.replace(/\.[^.]+$/, '') + '.pdf', storageKey: r.storageKey };
}

function schedule(versionId: string) {
  if (!queue.includes(versionId)) queue.push(versionId);
  if (!running) void drain();
}

async function drain() {
  running = true;
  try {
    while (queue.length) {
      const id = queue.shift()!;
      await build(id).catch(async (e) => {
        console.error('Office-Vorschau', e);
        await db.update(filePreview).set({ state: 'failed', reason: 'damaged', updatedAt: new Date() }).where(and(eq(filePreview.versionId, id), eq(filePreview.state, 'pending'))).catch(() => {});
      });
    }
  } finally {
    running = false;
  }
}

async function build(versionId: string) {
  const [row] = await db
    .select({ p: filePreview, v: fileVersion, name: file.name, workspaceId: file.workspaceId })
    .from(filePreview)
    .innerJoin(fileVersion, eq(fileVersion.id, filePreview.versionId))
    .innerJoin(file, eq(file.id, fileVersion.fileId))
    .where(eq(filePreview.versionId, versionId));
  if (!row || row.p.state !== 'pending') return;
  const ext = officeExt(row.name)!;
  const fail = (reason: NonNullable<typeof row.p.reason>) => db.update(filePreview).set({ state: 'failed', reason, updatedAt: new Date() }).where(eq(filePreview.versionId, versionId));
  if (!converter()) return fail('unavailable');
  if (row.v.size > maxBytes()) return fail('too_large');
  const { stream } = await storage.open(row.v.storageKey);
  const data = new Uint8Array(await new Response(stream).arrayBuffer());
  const r = await toPdf(data, ext);
  if (!r.ok) return fail(r.reason);
  const key = `${row.workspaceId}/${randomUUID()}`;
  await storage.storeBuffer(r.pdf, key);
  await db.update(filePreview).set({ state: 'ready', reason: null, storageKey: key, pages: r.pages, sheets: sheetNames(data, ext), converter: converter(), updatedAt: new Date() }).where(eq(filePreview.versionId, versionId));
}

/** Beim Start: liegengebliebene Aufträge wieder aufnehmen */
export async function resumePreviews() {
  const rows = await db.select({ id: filePreview.versionId }).from(filePreview).where(and(eq(filePreview.state, 'pending'), lt(filePreview.updatedAt, new Date(Date.now() + 1))));
  for (const r of rows) schedule(r.id);
}

/** Wartet, bis die Warteschlange leer ist (Tests) */
export async function idle() {
  while (running || queue.length) await new Promise((r) => setTimeout(r, 50));
}
