/*
 * ADR 0273: KaBa project export (`kaba-project-export`, schema 1; contract docs/product/kaba-import-vertrag.md) → this
 * project. Read and check the package (ZIP paths, sizes, schema, SHA-256 of every file), show a preview, then import
 * everything in ONE operation: statuses, labels, tasks with rich descriptions, checklists, comments, dependencies,
 * references and attachments. A failure leaves nothing behind; the same export cannot be imported twice into a
 * project. The KaBa board stays unchanged. No accounts, invitations, links or teams are created.
 */
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { and, eq, sql } from 'drizzle-orm';
import { strFromU8, unzipSync } from 'fflate';
import { z } from 'zod';
import type { KabaImportOptions, KabaImportPreviewDto, KabaImportResult } from '@werft/contracts';
import { normalizeColor, TASK_TITLE_MAX, type DescriptionNode, type Priority } from '@werft/domain';
import { AppError, unprocessable } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import * as files from '../../platform/files.js';
import { runOperation } from '../../platform/ops.js';
import { insertStored, cleanName } from '../attachments/service.js';
import { insertComment } from '../comments/service.js';
import { addLinkTx } from '../links/service.js';
import { withoutNotifications } from '../notifications/service.js';
import { addDependenciesTx, areaOfTask, emitTask, reload, type ProjectCtx } from '../tasks/service.js';
import { importPlanTx } from './service.js';
import { htmlToDescription } from './richtext.js';

export const KABA_LIMITS = { bytes: 200 * 1024 * 1024, entries: 20_000, columns: 50, labels: 50, cards: 5000, people: 200, comments: 500, checklist: 100 } as const;

const id = z.string().min(1).max(64);
const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/).nullable();
const manifestSchema = z.object({
  format: z.literal('kaba-project-export'),
  schemaVersion: z.number().int(),
  exportId: z.string().uuid(),
  source: z.object({ app: z.literal('kaba'), version: z.string().max(40), boardId: id, exportedAt: z.string().max(40) }),
  counts: z.record(z.string(), z.number().int().nonnegative()),
  excluded: z.array(z.string().max(80)).max(50),
  files: z.array(z.object({ id, cardId: id, name: z.string().min(1).max(500), sha256: z.string().regex(/^[0-9a-f]{64}$/), bytes: z.number().int().nonnegative(), mime: z.string().max(200) })).max(KABA_LIMITS.entries),
});
const boardSchema = z.object({
  board: z.object({ id, title: z.string().max(500), descriptionHtml: z.string().max(200_000).nullable() }),
  columns: z.array(z.object({ id, name: z.string().max(200), meaning: z.enum(['open', 'active', 'done']) })).min(1).max(KABA_LIMITS.columns),
  labels: z.array(z.object({ id, name: z.string().max(200), color: z.string().max(32) })).max(KABA_LIMITS.labels),
  people: z.array(z.object({ key: id, name: z.string().max(200), email: z.string().max(320) })).max(KABA_LIMITS.people),
  cards: z
    .array(
      z.object({
        id,
        columnId: id,
        title: z.string().max(2000),
        descriptionHtml: z.string().max(200_000).nullable(),
        startDate: day,
        dueDate: day,
        priority: z.number().int().min(0).max(4),
        completedAt: z.string().max(40).nullable(),
        blockedReason: z.string().max(2000).nullable(),
        labelIds: z.array(id).max(50),
        ownerKey: id.nullable(),
        memberKeys: z.array(id).max(50),
        checklist: z.array(z.object({ text: z.string().max(5000), done: z.boolean() })).max(1000),
        dependsOn: z.array(id).max(200),
        relations: z.array(z.object({ cardId: id, kind: z.enum(['related', 'basis', 'delivers']) })).max(200),
        comments: z.array(z.object({ authorKey: id, createdAt: z.string().max(40), format: z.enum(['text', 'html']), body: z.string().max(100_000) })).max(KABA_LIMITS.comments),
        fileIds: z.array(id).max(1000),
      }),
    )
    .max(KABA_LIMITS.cards),
});
type Manifest = z.infer<typeof manifestSchema>;
type Board = z.infer<typeof boardSchema>;
export interface KabaPackage {
  manifest: Manifest;
  board: Board;
  data: Map<string, Uint8Array>;
  bytes: number;
}

const bad = (msg: string) => unprocessable(`Das KaBa-Paket ist ungültig: ${msg}`);

/** Recognise a KaBa project export without unpacking everything (first entries of the archive) */
export function looksLikeKaba(body: Uint8Array): boolean {
  return body[0] === 0x50 && body[1] === 0x4b && strFromU8(body.subarray(0, Math.min(body.length, 4096)), true).includes('manifest.json');
}

export function parseKabaPackage(body: Uint8Array): KabaPackage {
  if (body.byteLength > KABA_LIMITS.bytes) throw new AppError(413, 'unprocessable', 'Das Paket ist zu groß (höchstens 200 MB).');
  if (body[0] !== 0x50 || body[1] !== 0x4b) throw bad('keine ZIP-Datei.');
  let entries = 0;
  let total = 0;
  let zip: Record<string, Uint8Array>;
  try {
    zip = unzipSync(body, {
      filter: (f) => {
        if (++entries > KABA_LIMITS.entries) throw bad('zu viele Einträge.');
        total += f.originalSize;
        if (total > KABA_LIMITS.bytes * 1.1) throw bad('entpackt zu groß.');
        const n = path.posix.normalize(f.name);
        if (f.name.includes('\\') || n.startsWith('/') || n.startsWith('..') || n !== f.name) throw bad(`unzulässiger Pfad „${f.name.slice(0, 80)}“.`);
        return !f.name.endsWith('/');
      },
    });
  } catch (e) {
    if (e instanceof AppError) throw e;
    throw bad('das Archiv lässt sich nicht lesen.');
  }
  const json = (name: string) => {
    const raw = zip[name];
    if (!raw) throw bad(`${name} fehlt.`);
    try {
      return JSON.parse(strFromU8(raw)) as unknown;
    } catch {
      throw bad(`${name} ist kein gültiges JSON.`);
    }
  };
  const m = manifestSchema.safeParse(json('manifest.json'));
  if (!m.success) throw bad('manifest.json passt nicht zum Format.');
  if (m.data.schemaVersion !== 1) throw unprocessable('Dieses KaBa-Paket stammt aus einer neueren oder unbekannten Fassung.');
  const b = boardSchema.safeParse(json('board.json'));
  if (!b.success) throw bad('board.json passt nicht zum Format.');
  const board = b.data;
  // references inside the package
  const columns = new Set(board.columns.map((c) => c.id));
  const labels = new Set(board.labels.map((l) => l.id));
  const people = new Set(board.people.map((p) => p.key));
  const cards = new Set(board.cards.map((c) => c.id));
  const fileIds = new Set(m.data.files.map((f) => f.id));
  if (cards.size !== board.cards.length) throw bad('doppelte Karten.');
  for (const c of board.cards) {
    if (!columns.has(c.columnId)) throw bad(`Karte „${c.title.slice(0, 60)}“ liegt in einer unbekannten Spalte.`);
    if (c.labelIds.some((l) => !labels.has(l)) || [...c.memberKeys, ...(c.ownerKey ? [c.ownerKey] : []), ...c.comments.map((x) => x.authorKey)].some((p) => !people.has(p)))
      throw bad(`Karte „${c.title.slice(0, 60)}“ verweist auf unbekannte Labels oder Personen.`);
    if (c.fileIds.some((f) => !fileIds.has(f))) throw bad(`Karte „${c.title.slice(0, 60)}“ verweist auf eine fehlende Datei.`);
  }
  // every file: present and with the right checksum
  const data = new Map<string, Uint8Array>();
  for (const f of m.data.files) {
    if (!cards.has(f.cardId)) throw bad(`Datei „${f.name.slice(0, 60)}“ gehört zu keiner Karte.`);
    if (data.has(f.sha256)) continue;
    const raw = zip[`files/${f.sha256}`];
    if (!raw) throw bad(`Datei „${f.name.slice(0, 60)}“ fehlt im Paket.`);
    if (createHash('sha256').update(raw).digest('hex') !== f.sha256) throw bad(`Prüfsumme von „${f.name.slice(0, 60)}“ stimmt nicht.`);
    data.set(f.sha256, raw);
  }
  return { manifest: m.data, board, data, bytes: body.byteLength };
}

async function previousImport(projectId: string, exportId: string) {
  const [row] = await db
    .select({ at: schema.taskImportSource.createdAt })
    .from(schema.taskImportSource)
    .where(and(eq(schema.taskImportSource.projectId, projectId), eq(schema.taskImportSource.exportId, exportId)));
  return row ?? null;
}

export async function kabaPreview(ctx: ProjectCtx, pkg: KabaPackage): Promise<KabaImportPreviewDto> {
  const { manifest, board } = pkg;
  const members = await db
    .select({ id: schema.user.id, email: schema.user.email, role: schema.projectMember.role })
    .from(schema.projectMember)
    .innerJoin(schema.user, eq(schema.user.id, schema.projectMember.userId))
    .where(eq(schema.projectMember.projectId, ctx.projectId));
  const byMail = new Map(members.filter((m) => m.role !== 'guest').map((m) => [m.email.toLowerCase(), m.id]));
  const prev = await previousImport(ctx.projectId, manifest.exportId);
  const cardsIn = (key: string) => board.cards.filter((c) => c.memberKeys.includes(key) || c.ownerKey === key).length;
  const excluded = [...manifest.excluded];
  if (board.cards.some((c) => c.ownerKey)) excluded.push('owner-as-assignee');
  if (board.cards.some((c) => c.completedAt)) excluded.push('completed-at');
  if (board.cards.some((c) => c.comments.length)) excluded.push('comment-authors');
  return {
    exportId: manifest.exportId,
    board: { title: board.board.title },
    source: { version: manifest.source.version, exportedAt: manifest.source.exportedAt },
    counts: {
      columns: board.columns.length,
      labels: board.labels.length,
      cards: board.cards.length,
      checklistItems: board.cards.reduce((s, c) => s + c.checklist.length, 0),
      comments: board.cards.reduce((s, c) => s + c.comments.length, 0),
      files: manifest.files.length,
      dependencies: board.cards.reduce((s, c) => s + c.dependsOn.length, 0),
      relations: board.cards.reduce((s, c) => s + c.relations.length, 0),
      archivedCards: manifest.counts.archivedCards ?? 0,
    },
    columns: board.columns.map((c) => ({ key: c.id, name: c.name, cards: board.cards.filter((x) => x.columnId === c.id).length })),
    labels: board.labels.map((l) => ({ name: l.name, color: labelColor(l.color) })),
    people: board.people.map((p) => ({ key: p.key, name: p.name, email: p.email, cards: cardsIn(p.key), suggestedUserId: (p.email && byMail.get(p.email.toLowerCase())) || null })),
    excluded,
    bytes: pkg.bytes,
    alreadyImported: prev ? { at: prev.at.toISOString() } : null,
  };
}

const KABA_COLORS: Record<string, string> = { yellow: 'amber', purple: 'violet', sky: 'blue', lime: 'green' };
function labelColor(c: string): string {
  return normalizeColor(KABA_COLORS[c] ?? c) ?? 'gray';
}

const fmtDate = (iso: string) => {
  const d = new Date(iso);
  return Number.isNaN(d.getTime()) ? iso.slice(0, 10) : `${String(d.getUTCDate()).padStart(2, '0')}.${String(d.getUTCMonth() + 1).padStart(2, '0')}.${d.getUTCFullYear()}`;
};
const text = (t: string): DescriptionNode => ({ type: 'paragraph', ...(t ? { content: [{ type: 'text', text: t }] } : {}) });
const withNotes = (doc: DescriptionNode | null, notes: string[]): DescriptionNode | null =>
  notes.length || doc ? { type: 'doc', content: [...(doc?.content ?? []), ...notes.map(text)] } : null;

export async function importKaba(ctx: ProjectCtx & { role: string }, pkg: KabaPackage, opts: KabaImportOptions) {
  const { manifest, board } = pkg;
  if (ctx.role === 'guest') throw new AppError(403, 'forbidden', 'Gäste können keine Boards importieren.');
  const nameOf = new Map(board.people.map((p) => [p.key, p.name]));
  const cardIds = new Set(board.cards.map((c) => c.id));
  const stored: string[] = [];
  try {
    const r = await withoutNotifications(() =>
      runOperation<KabaImportResult>(
        { scope: ctx.workspaceId, actorId: ctx.actor.id, opId: opts.opId, kind: 'task.import.kaba', request: { projectId: ctx.projectId, exportId: manifest.exportId, listId: opts.listId ?? null, useSourceColumns: opts.useSourceColumns, memberMap: opts.memberMap } },
        201,
        async (tx) => {
          await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'kaba-import:' + ctx.projectId}))`);
          const [prev] = await tx
            .select({ id: schema.taskImportSource.id })
            .from(schema.taskImportSource)
            .where(and(eq(schema.taskImportSource.projectId, ctx.projectId), eq(schema.taskImportSource.exportId, manifest.exportId)));
          if (prev) throw unprocessable('Dieses KaBa-Paket wurde schon in dieses Projekt importiert.');

          const plan = {
            columns: board.columns.map((c) => ({ key: c.id, title: c.name.trim() || 'Spalte' })),
            labels: board.labels.map((l) => ({ key: l.id, name: l.name.slice(0, 40), color: labelColor(l.color) as never })),
            members: board.people.map((p) => ({ key: p.key, name: p.name.trim() || p.email || 'Unbekannt' })),
            tasks: board.cards.map((c) => {
              const notes = [
                ...(c.blockedReason !== null ? [`Blockiert (aus KaBa)${c.blockedReason ? `: ${c.blockedReason}` : ''}`] : []),
                ...(c.checklist.length > KABA_LIMITS.checklist ? [`Weitere Checklistenpunkte aus KaBa: ${c.checklist.slice(KABA_LIMITS.checklist).map((i) => `${i.done ? '☑' : '☐'} ${i.text}`).join(' · ')}`] : []),
              ];
              return {
                key: c.id,
                columnKey: c.columnId,
                title: (c.title.trim() || 'Ohne Titel').slice(0, TASK_TITLE_MAX),
                description: '',
                descriptionDoc: withNotes(htmlToDescription(c.descriptionHtml), notes),
                labelKeys: c.labelIds,
                memberKeys: c.memberKeys,
                dueDate: c.dueDate,
                startDate: c.startDate,
                // KaBa 1 low... 4 urgent; Werft 1 urgent... 4 low
                priority: c.priority >= 1 && c.priority <= 4 ? ((5 - c.priority) as Priority) : null,
                completed: !!c.completedAt,
                checklist: c.checklist
                  .slice(0, KABA_LIMITS.checklist)
                  .map((i) => ({ text: i.text.trim().slice(0, 1000), done: i.done }))
                  .filter((i) => i.text),
              };
            }),
          };
          const base = await importPlanTx(tx, ctx, opts.opId, { listId: opts.listId, useSourceColumns: opts.useSourceColumns, memberMap: opts.memberMap, plan });
          const taskOf = (cardId: string) => base.idByKey.get(cardId)!;
          const titleOf = new Map(base.items.map((t) => [t.id, t.title]));

          let comments = 0;
          let deps = 0;
          let skippedDependencies = 0;
          let relations = 0;
          let attached = 0;
          for (const c of board.cards) {
            const taskId = taskOf(c.id);
            for (const m of c.comments) {
              const head = `${nameOf.get(m.authorKey) ?? 'Unbekannt'} · ${fmtDate(m.createdAt)} (aus KaBa)`;
              const body = m.format === 'html' ? htmlToDescription(m.body) : htmlToDescription(`<p>${m.body.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\n/g, '<br>')}</p>`);
              const bodyDoc: DescriptionNode = { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: head, marks: [{ type: 'italic' }] }] }, ...(body?.content ?? [])] };
              await insertComment(tx, ctx, opts.opId, taskId, { body: '', bodyDoc });
              comments++;
            }
            const preds = c.dependsOn.filter((d) => cardIds.has(d) && d !== c.id).map(taskOf);
            let added = 0;
            for (const p of preds) {
              try {
                await addDependenciesTx(tx, ctx, taskId, [p]);
                added++;
              } catch (e) {
                if (e instanceof AppError && e.status === 422) skippedDependencies++;
                else throw e;
              }
            }
            if (added) {
              deps += added;
              const cur = await reload(tx, ctx, taskId);
              await tx.update(schema.task).set({ version: cur.version + 1, updatedAt: new Date() }).where(eq(schema.task.id, taskId));
              await emitTask(tx, ctx, opts.opId, await reload(tx, ctx, taskId), { action: 'updated', fields: ['dependencies'] });
            }
            for (const rel of c.relations) {
              if (!cardIds.has(rel.cardId) || rel.cardId === c.id) continue;
              const other = taskOf(rel.cardId);
              await addLinkTx(tx, ctx, opts.opId, { kind: 'task', id: taskId }, { kind: 'task', id: other }, [await areaOfTask(tx, taskId), await areaOfTask(tx, other)]);
              relations++;
            }
          }
          // attachments: store each file under a new key, then register it (a failure removes every stored file)
          for (const f of manifest.files) {
            const taskId = taskOf(f.cardId);
            const fileId = randomUUID();
            const storageKey = `${ctx.workspaceId}/${fileId}`;
            const { size, sha256 } = await files.storeBuffer(pkg.data.get(f.sha256)!, storageKey);
            stored.push(storageKey);
            const mime = /^[\w.+-]+\/[\w.+-]+$/.test(f.mime) ? f.mime.toLowerCase() : 'application/octet-stream';
            await insertStored(tx, ctx, opts.opId, { id: taskId, title: titleOf.get(taskId) ?? '' }, { id: fileId, name: cleanName(f.name), mime, size, sha256, storageKey });
            attached++;
          }
          const result: KabaImportResult = { tasks: base.items.length, statuses: base.statuses, labels: base.labels, comments, files: attached, dependencies: deps, relations, skippedDependencies, held: base.held };
          await tx.insert(schema.taskImportSource).values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, source: 'kaba', exportId: manifest.exportId, importedBy: ctx.actor.id, counts: { ...result } as Record<string, number> });
          return result;
        },
      ),
    );
    if (r.replayed) for (const k of stored) await files.remove(k).catch(() => {});
    return r;
  } catch (e) {
    for (const k of stored) await files.remove(k).catch(() => {});
    throw e;
  }
}
