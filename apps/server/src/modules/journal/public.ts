import { createHash } from 'node:crypto';
import { and, desc, eq, ilike, inArray, isNull, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { descriptionFromText, INLINE_IMAGE_TYPES, type DescriptionNode } from '@werft/domain';
import { JOURNAL_KINDS, type LinkedItemDto, type PublicJournalLink, type JournalShareScope, type PublicJournalEntry, type PublicJournalFile, type PublicJournalInfo, type PublicJournalPage } from '@werft/contracts';
import { badRequest } from '../../app/errors.js';
import { db, schema } from '../../platform/db/index.js';
import { areaCondition, type Access } from '../access/service.js';
import { areaScope, scopeCondition } from '../areas/service.js';
import { journalLinks } from '../links/service.js';
import { attachmentsFor } from '../talk/attachments.js';
import type { ProjectCtx } from '../tasks/service.js';
import { richHtml, xml } from './render.js';
import { journalEntry as j } from './schema.js';
import { originCondition } from './origin.js';

/**
 * ADR 0214: Projektjournal über einen Freigabelink. Gezeigt wird ausschließlich, was der Umfang erlaubt: nicht
 * archiviert, nicht intern, in einem Bereich ohne Team-/Privatschutz (`publicAccess`), Arten und Zeitraum des Links.
 * Suche und Filter der Ansicht wirken nur innerhalb dieses Umfangs. Keine Personen-IDs, keine internen Adressen.
 */
export interface JournalSource {
  workspaceId: string;
  projectId: string;
  /** Bereich des Links; null = ganzes Projekt */
  root: string | null;
  scope: JournalShareScope;
  access: Access;
}
export type PublicFilters = { q?: string; kind?: string; from?: string; until?: string; area?: string; after?: string; origin?: string };
export type FileUrls = (attachmentId: string, image: boolean) => Pick<PublicJournalFile, 'downloadUrl' | 'previewUrl'>;

/** Verknüpfungen, deren Titel öffentlich erscheinen dürfen – keine Kontakte, Kommentare, Eingänge, Budgets o. Ä. */
const PUBLIC_LINK_KINDS = new Set(['task', 'page', 'file', 'folder', 'event', 'decision', 'goal', 'risk', 'topic']);
const day = z.iso.date();

/** Grenzen des Links – gelten für Liste, Zähler und jeden Dateiabruf. */
export function scopeWhere(src: JournalSource): SQL {
  const { scope } = src;
  return and(
    eq(j.workspaceId, src.workspaceId), eq(j.projectId, src.projectId), isNull(j.archivedAt), eq(j.internal, false),
    areaCondition(src.access, j.areaId),
    scope.kinds.length ? inArray(j.kind, scope.kinds) : undefined,
    scope.from ? sql`${j.occurredOn} >= ${scope.from}::date` : undefined,
    scope.until ? sql`${j.occurredOn} <= ${scope.until}::date` : undefined,
  )!;
}

export async function info(src: JournalSource): Promise<PublicJournalInfo> {
  const { scope } = src;
  const names = await areaNames(src);
  return {
    area: src.root ? names.get(src.root) ?? null : null,
    kinds: scope.kinds.length ? scope.kinds : [...JOURNAL_KINDS],
    from: scope.from, until: scope.until,
    people: scope.people, attachments: scope.attachments, links: scope.links,
    // Ältere Links (vor 0.208) haben keine Angabe: grafisch
    view: scope.view ?? 'visual',
    areas: scope.areas ? [...src.access.areas].map(id => ({ id, name: names.get(id) ?? '' })).filter(a => a.name).sort((a, b) => a.name.localeCompare(b.name, 'de')) : null,
  };
}

async function areaNames(src: JournalSource) {
  const rows = await db.select({ id: schema.area.id, name: schema.area.name }).from(schema.area).where(eq(schema.area.projectId, src.projectId));
  return new Map(rows.map(r => [r.id, r.name]));
}

async function filters(src: JournalSource, f: PublicFilters): Promise<SQL | undefined> {
  for (const d of [f.from, f.until]) if (d && !day.safeParse(d).success) throw badRequest('Bitte ein gültiges Datum angeben.');
  if (f.from && f.until && f.from > f.until) throw badRequest('Das Enddatum liegt vor dem Anfangsdatum.');
  if (f.kind && !(JOURNAL_KINDS as readonly string[]).includes(f.kind)) throw badRequest('Unbekannte Art des Eintrags.');
  const q = (f.q ?? '').trim().slice(0, 100);
  const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
  // Bereichsfilter nur, wenn der Link Bereichsnamen zeigt; außerhalb des Umfangs bleibt die Liste leer.
  const area = src.scope.areas && f.area ? scopeCondition(await areaScope(db, src.projectId, f.area), j.areaId) : undefined;
  return and(
    f.kind ? eq(j.kind, f.kind as (typeof JOURNAL_KINDS)[number]) : undefined,
    f.from ? sql`${j.occurredOn} >= ${f.from}::date` : undefined,
    f.until ? sql`${j.occurredOn} <= ${f.until}::date` : undefined,
    area,
    // ADR 0216: Herkunft filtern nur, wenn der Link Verknüpfungen zeigt
    src.scope.links ? originCondition(f.origin) : undefined,
    q ? or(ilike(j.title, pattern), ilike(j.body, pattern)) : undefined,
  );
}

export async function page(src: JournalSource, f: PublicFilters, urls: FileUrls): Promise<PublicJournalPage> {
  let cursor: { day: string; at: string; id: string } | undefined;
  if (f.after) {
    try { cursor = z.object({ day: z.iso.date(), at: z.iso.datetime(), id: z.uuid() }).parse(JSON.parse(Buffer.from(f.after, 'base64url').toString('utf8'))); }
    catch { throw badRequest('Ungültiger Journal-Cursor.'); }
  }
  const base = and(scopeWhere(src), await filters(src, f));
  const at = sql`date_trunc('milliseconds', ${j.createdAt})`;
  const rows = await db.select().from(j)
    .where(and(base, cursor ? sql`(${j.occurredOn}, ${at}, ${j.id}) < (${cursor.day}::date, ${cursor.at}::timestamptz, ${cursor.id}::uuid)` : undefined))
    .orderBy(desc(j.occurredOn), desc(at), desc(j.id)).limit(31);
  const [{ n }] = await db.select({ n: sql<number>`count(*)::int` }).from(j).where(base) as [{ n: number }];
  const more = rows.length > 30, items = rows.slice(0, 30), last = items.at(-1);
  return {
    items: await entries(src, items, urls),
    next: more && last ? Buffer.from(JSON.stringify({ day: last.occurredOn, at: last.createdAt.toISOString(), id: last.id })).toString('base64url') : null,
    total: n,
  };
}

async function entries(src: JournalSource, rows: (typeof j.$inferSelect)[], urls: FileUrls): Promise<PublicJournalEntry[]> {
  if (!rows.length) return [];
  const { scope } = src;
  const ids = rows.map(r => r.id);
  const names = new Map<string, string>();
  if (scope.people) {
    const members = await db.select({ id: schema.user.id, name: schema.user.name }).from(schema.projectMember)
      .innerJoin(schema.user, eq(schema.user.id, schema.projectMember.userId)).where(eq(schema.projectMember.projectId, src.projectId));
    members.forEach(m => names.set(m.id, m.name));
  }
  const person = (id: string) => names.get(id) ?? 'Person';
  const areas = scope.areas ? await areaNames(src) : new Map<string, string>();
  const files = scope.attachments ? await attachmentsFor(db, src.workspaceId, ids) : new Map();
  const key = scope.links ? (await db.select({ key: schema.project.key }).from(schema.project).where(eq(schema.project.id, src.projectId)))[0]?.key ?? '' : '';
  const links = scope.links ? await journalLinks(db, { workspaceId: src.workspaceId, projectId: src.projectId, access: src.access } as unknown as ProjectCtx, ids, false) : new Map();
  return rows.map(r => {
    const own: PublicJournalFile[] = (files.get(r.id) ?? []).map((a: { id: string; name: string; mime: string; size: number }) => {
      const image = (INLINE_IMAGE_TYPES as readonly string[]).includes(a.mime);
      return { name: a.name, mime: a.mime, size: a.size, image, ...urls(a.id, image) };
    });
    const byId = new Map<string, PublicJournalFile>((files.get(r.id) ?? []).map((a: { id: string }, i: number) => [a.id, own[i]!]));
    const doc: DescriptionNode = r.bodyDoc ?? descriptionFromText(r.body.replace(/<@([^>]+)>/g, (_m, id: string) => person(id)));
    const html = richHtml(doc, {
      name: person,
      image: id => {
        const file = id ? byId.get(id) : undefined;
        return file?.image && file.previewUrl ? `<figure><img src="${xml(file.previewUrl)}" alt="${xml(file.name)}" loading="lazy" /></figure>` : '';
      },
      // Interne Werft-Adressen (/a/…) bleiben Text; externe Links öffnen getrennt und ohne Referrer.
      href: h => /^(https?:|mailto:)/i.test(h) ? h : null,
      linkAttrs: ' target="_blank" rel="noopener noreferrer nofollow"',
    });
    const entry: PublicJournalEntry = {
      key: createHash('sha256').update(r.id).digest('base64url').slice(0, 12),
      title: r.title, kind: r.kind, occurredOn: r.occurredOn, html,
      updatedAt: r.version > 1 ? r.updatedAt.toISOString() : null,
    };
    if (scope.areas) entry.area = r.areaId ? areas.get(r.areaId) ?? null : null;
    if (scope.people) entry.author = r.authorId ? names.get(r.authorId) ?? null : null;
    if (scope.attachments) entry.files = own;
    if (scope.links) {
      const all = (links.get(r.id) ?? []) as LinkedItemDto[];
      const origin = all.find(l => l.relation === 'origin' && (PUBLIC_LINK_KINDS.has(l.kind) || l.kind === 'comment'));
      entry.origin = origin ? publicLink(origin, key) : null;
      entry.links = all.filter(l => l !== origin && PUBLIC_LINK_KINDS.has(l.kind)).map(l => publicLink(l, key));
    }
    return entry;
  });
}

/**
 * ADR 0216: Verknüpfung für Gäste – Art, Titel, Erledigt, bei Aufgaben der Schlüssel. Ein Kommentar erscheint nur als
 * „Kommentar zur Aufgabe …“ (Titel der Aufgabe), nie mit seinem Text.
 */
function publicLink(l: LinkedItemDto, key: string): PublicJournalLink {
  if (l.kind === 'comment') return { kind: 'comment', title: l.taskTitle ?? '', taskTitle: l.taskTitle ?? null, done: false };
  return { kind: l.kind, title: l.title, done: l.done, ...(l.kind === 'task' && l.number ? { key: `${key}-${l.number}` } : {}) };
}

/** Anhang eines Eintrags im Umfang – jeder Abruf prüft Link-Umfang, Eintrag und Anhang neu. */
export async function file(src: JournalSource, attachmentId: string) {
  if (!src.scope.attachments) return null;
  const a = schema.talkAttachment;
  const [row] = await db.select({ storageKey: a.storageKey, name: a.name, mime: a.mime }).from(a)
    .innerJoin(j, eq(j.id, a.targetId))
    .where(and(eq(a.id, attachmentId), eq(a.workspaceId, src.workspaceId), eq(a.projectId, src.projectId), eq(a.targetKind, 'journal'), isNull(a.deletedAt), scopeWhere(src)));
  return row ?? null;
}
