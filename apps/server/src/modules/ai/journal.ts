/*
 * ADR 0326: AI journal. A project lead lets the assistant keep the journal: once a day (the previous day) or once a week
 * (the previous Monday to Sunday) it writes a summary entry – what was completed, created and changed, which documents,
 * notes, dates and decisions moved – with every item linked, so the entry is a table of contents to click through.
 * The lists are built from the activity feed, not by the AI; the AI only writes a short introduction from them. Everyone
 * who can read the entry must be allowed to see every item in it, so only items all readers see are listed. Periods
 * without changes leave no entry. Entries are internal (never in a share link), carry no author and are marked as AI.
 */
import { and, eq, inArray, sql } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { AI_JOURNAL_MODES, fullSearchQuery, LINK_KINDS, type AiJournalDto, type AiJournalMode, type LinkKind, type SearchContentHit } from '@werft/contracts';
import { addDays, descriptionText, todayIn, utcToZoned, validDescription, weekdayIndex, type DescriptionNode } from '@werft/domain';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { forbidden, notFound } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { singleton } from '../../platform/cluster.js';
import { db, schema as s } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { hit } from '../../platform/ratelimit.js';
import { accessFor } from '../access/service.js';
import { journalEntry } from '../journal/schema.js';
import * as journalRepo from '../journal/repository.js';
import { addLinkTx, checkRef } from '../links/service.js';
import { policyAllows } from '../policies/rules.js';
import { activityRows, contentRows, type ActivityRow } from '../search/repository.js';
import { searchContext, type SearchContext } from '../search/policy.js';
import { settingsOf } from './assistant.js';
import { aiConn, complete } from './client.js';
import type { AiCtx } from './service.js';

/** from this hour (instance time zone) the previous day or week is summarised */
export const JOURNAL_HOUR = 6;
/** at most this many items per entry (and as many links) */
export const MAX_ITEMS = 40;
const MAX_READERS = 60;

type Setting = { mode: AiJournalMode; by: string; last?: string | null; events?: boolean; cursor?: number } | null | undefined;
export interface Period { key: string; from: string; to: string; kind: 'day' | 'week' }

/** The period due at this moment, or null (before JOURNAL_HOUR) */
export function duePeriod(mode: AiJournalMode, today: string, hour: number): Period | null {
  if (mode === 'off' || hour < JOURNAL_HOUR) return null;
  if (mode === 'daily') {
    const d = addDays(today, -1);
    return { key: `day:${d}`, from: d, to: d, kind: 'day' };
  }
  const monday = addDays(today, -weekdayIndex(today) - 7);
  return { key: `week:${monday}`, from: monday, to: addDays(monday, 6), kind: 'week' };
}

const allowedNow = async (workspaceId: string) => !!aiConn() && !!(await settingsOf()).journal && (await policyAllows(workspaceId, 'ai'));
const settingOf = async (projectId: string): Promise<Setting> => {
  const [p] = await db.select({ settings: s.project.settings }).from(s.project).where(eq(s.project.id, projectId));
  return (p?.settings as { aiJournal?: Setting } | undefined)?.aiJournal;
};

export async function aiJournalOf(ctx: AiCtx): Promise<AiJournalDto> {
  if (ctx.role === 'guest') throw notFound();
  const setting = await settingOf(ctx.projectId);
  return { allowed: await allowedNow(ctx.workspaceId), mode: setting?.mode ?? 'off', events: !!setting?.events, canManage: ctx.role === 'lead' };
}

export async function setAiJournal(ctx: AiCtx, input: { opId: string; mode: AiJournalMode; events?: boolean }) {
  if (ctx.role !== 'lead') throw forbidden('Nur die Projektleitung kann das KI-Journal einstellen.');
  const before = await settingOf(ctx.projectId);
  const events = input.events ?? !!before?.events;
  if ((input.mode !== 'off' || events) && !(await allowedNow(ctx.workspaceId))) throw forbidden('Das KI-Journal ist in dieser Instanz nicht freigeschaltet.');
  if (!AI_JOURNAL_MODES.includes(input.mode)) throw notFound();
  // the period that is due right now is not written backwards: the journal starts with the next one
  const today = todayIn(config.timeZone);
  const last = duePeriod(input.mode, today, 24)?.key ?? null;
  // ADR 0328: decisions and milestones are written from the moment this is switched on (no backlog)
  const cursor = events ? (before?.events && before.cursor ? before.cursor : ((await db.select({ max: sql<number>`coalesce(max(${s.event.id}), 0)::bigint` }).from(s.event))[0]?.max ?? 0)) : undefined;
  const value = input.mode === 'off' && !events ? null : { mode: input.mode, by: ctx.actor.id, last, ...(events ? { events: true, cursor: Number(cursor) } : {}) };
  await db.update(s.project).set({ settings: sql`coalesce(${s.project.settings}, '{}'::jsonb) || jsonb_build_object('aiJournal', ${JSON.stringify(value)}::jsonb)` }).where(eq(s.project.id, ctx.projectId));
  await audit(db, { workspaceId: ctx.workspaceId, projectId: ctx.projectId, actorId: ctx.actor.id, action: 'ai.journal', detail: { mode: input.mode, events } });
  return aiJournalOf(ctx);
}

/** „Jetzt zusammenfassen“: today so far or this week so far, written right away (no deduplication) */
export async function runNow(ctx: AiCtx, period: 'day' | 'week', lang: 'de' | 'en') {
  if (ctx.role !== 'lead') throw forbidden('Nur die Projektleitung kann das KI-Journal einstellen.');
  if (!(await allowedNow(ctx.workspaceId))) throw notFound();
  await hit(`ai:${ctx.actor.id}`, 20, 10 * 60_000);
  const today = todayIn(config.timeZone);
  const from = period === 'day' ? today : addDays(today, -weekdayIndex(today));
  const [u] = await db.select({ id: s.user.id, name: s.user.name, email: s.user.email }).from(s.user).where(eq(s.user.id, ctx.actor.id));
  return summarize(ctx.projectId, u!, { key: `manual:${randomUUID()}`, from, to: today, kind: period }, lang);
}

/** Hourly: every project with an AI journal whose period is due */
export async function runAiJournal(now = new Date()): Promise<number> {
  if (!aiConn() || !(await settingsOf()).journal) return 0;
  let written = 0;
  await singleton('ai-journal', async () => {
    const local = utcToZoned(now, config.timeZone);
    const rows = await db.select({ id: s.project.id, workspaceId: s.project.workspaceId, settings: s.project.settings }).from(s.project)
      .where(and(sql`${s.project.settings}->'aiJournal'->>'mode' in ('daily','weekly')`, sql`${s.project.archivedAt} is null`));
    for (const p of rows) {
      const setting = (p.settings as { aiJournal?: Setting }).aiJournal!;
      const period = duePeriod(setting.mode, local.day, Number(local.time.slice(0, 2)));
      if (!period || setting.last === period.key) continue;
      await db.update(s.project).set({ settings: sql`jsonb_set(${s.project.settings}, '{aiJournal,last}', to_jsonb(${period.key}::text))` }).where(eq(s.project.id, p.id));
      if (!(await policyAllows(p.workspaceId, 'ai'))) continue;
      // acts with the rights of the lead who switched it on – or of another lead, if that person no longer is one
      const leads = await db.select({ id: s.user.id, name: s.user.name, email: s.user.email, language: s.user.language }).from(s.projectMember).innerJoin(s.user, eq(s.user.id, s.projectMember.userId))
        .where(and(eq(s.projectMember.projectId, p.id), eq(s.projectMember.role, 'lead')));
      const lead = leads.find((l) => l.id === setting.by) ?? leads[0];
      if (!lead) continue;
      try {
        if (await summarize(p.id, lead, period, (lead.language ?? config.defaultLanguage) === 'en' ? 'en' : 'de')) written++;
      } catch (e) {
        console.error('KI-Journal', p.id, e instanceof Error ? e.message : e);
      }
    }
  });
  return written;
}

/* ---------- the summary ---------- */

type Group = 'done' | 'new' | 'tasks' | 'docs' | 'events' | 'decisions' | 'talk' | 'other';
const ORDER: Group[] = ['done', 'new', 'tasks', 'docs', 'events', 'decisions', 'talk', 'other'];
const HEADINGS: Record<'de' | 'en', Record<Group, string>> = {
  de: { done: 'Erledigte Aufgaben', new: 'Neue Aufgaben', tasks: 'Bearbeitete Aufgaben', docs: 'Dokumente, Notizen und Dateien', events: 'Termine', decisions: 'Entscheidungen', talk: 'Themen und Besprechungen', other: 'Weiteres' },
  en: { done: 'Completed tasks', new: 'New tasks', tasks: 'Tasks worked on', docs: 'Documents, notes and files', events: 'Dates', decisions: 'Decisions', talk: 'Topics and discussions', other: 'More' },
};
interface Item { hit: SearchContentHit; group: Group; people: Set<string>; actions: Set<string>; count: number }

function groupOf(hit: SearchContentHit, actions: Set<string>): Group {
  if (hit.kind === 'task') return actions.has('completed') && hit.completed ? 'done' : actions.has('created') ? 'new' : 'tasks';
  if (['page', 'file', 'folder'].includes(hit.kind)) return 'docs';
  if (hit.kind === 'event') return 'events';
  if (hit.kind === 'decision') return 'decisions';
  if (['topic', 'journal'].includes(hit.kind)) return 'talk';
  return 'other';
}

const fmt = (day: string, lang: 'de' | 'en') => (lang === 'de' ? day.split('-').reverse().join('.') : day);
export function titleOf(p: Period, lang: 'de' | 'en', manual = p.key.startsWith('manual:')) {
  if (p.kind === 'day') return lang === 'de' ? `${manual ? 'Zwischenstand' : 'Tageszusammenfassung'} ${fmt(p.from, lang)}` : `${manual ? 'Update' : 'Daily summary'} ${fmt(p.from, lang)}`;
  const span = `${fmt(p.from, lang)} – ${fmt(p.to, lang)}`;
  return lang === 'de' ? `${manual ? 'Zwischenstand der Woche' : 'Wochenzusammenfassung'} ${span}` : `${manual ? 'Week so far' : 'Weekly summary'} ${span}`;
}

/** Writes the entry; false when nothing (visible to all readers) changed in the period */
async function summarize(projectId: string, lead: { id: string; name: string; email: string }, period: Period, lang: 'de' | 'en'): Promise<boolean> {
  const [p] = await db.select({ id: s.project.id, name: s.project.name, workspaceId: s.project.workspaceId, key: s.project.key }).from(s.project).where(eq(s.project.id, projectId));
  if (!p) return false;
  const leadCtx = await searchContext(asUser(lead), fullSearchQuery.parse({ project: projectId }));

  // what happened in the period (activity feed, as the lead sees it)
  const activities: ActivityRow[] = [];
  let before: number | undefined;
  for (let page = 0; page < 6; page++) {
    const rows = await activityRows(leadCtx, fullSearchQuery.parse({ mode: 'activities', from: period.from, to: period.to, limit: 100 }), before);
    activities.push(...rows.slice(0, 100));
    if (rows.length <= 100) break;
    before = rows[99]!.seq;
  }
  if (!activities.length) return false;

  const readers = await readersOf(projectId, lead, leadCtx);
  if (readers.length > MAX_READERS) return false;
  const allQ = fullSearchQuery.parse({ mode: 'contents', limit: 100 });
  const ids = [...new Set(activities.flatMap((r) => [r.meta.taskId ?? (r.kind === 'comment' ? null : r.entityId)].filter((id): id is string => !!id && /^[0-9a-f-]{36}$/.test(id))))];
  const visible = new Map<string, SearchContentHit>();
  for (let i = 0; i < ids.length; i += 100) {
    const chunk = ids.slice(i, i + 100);
    const sets = await Promise.all(readers.map(async (ctx) => new Set((await contentRows(ctx, allQ, undefined, chunk)).map((h) => `${h.kind}:${h.id}`))));
    for (const h of await contentRows(leadCtx, allQ, undefined, chunk)) if (sets.every((x) => x.has(`${h.kind}:${h.id}`))) visible.set(`${h.kind}:${h.id}`, h);
  }

  const items = new Map<string, Item>();
  for (const r of activities) {
    const key = r.meta.taskId ? `task:${r.meta.taskId}` : `${r.kind}:${r.entityId}`;
    const hit = visible.get(key);
    if (!hit) continue;
    const it = items.get(key) ?? { hit, group: 'other' as Group, people: new Set<string>(), actions: new Set<string>(), count: 0 };
    if (r.actorName) it.people.add(r.actorName);
    if (r.meta.action) it.actions.add(r.kind === 'comment' ? 'commented' : r.meta.action);
    it.count++;
    items.set(key, it);
  }
  if (!items.size) return false;
  for (const it of items.values()) it.group = groupOf(it.hit, it.actions);
  const sorted = [...items.values()].sort((a, b) => ORDER.indexOf(a.group) - ORDER.indexOf(b.group) || b.count - a.count).slice(0, MAX_ITEMS);

  // the AI writes only the introduction, from the same list everyone can see
  const listText = sorted.map((it) => `${HEADINGS.de[it.group]}: ${it.hit.taskKey ? `${it.hit.taskKey} ` : ''}„${it.hit.title.slice(0, 140)}“ (${[...it.actions].join(', ')}; ${[...it.people].join(', ') || 'Werft'})`).join('\n');
  let intro = '';
  try {
    intro = (
      await complete(
        `Du führst das Projektjournal des Projekts „${p.name}“. Schreibe eine kurze Einleitung (2–4 Sätze, ${lang === 'de' ? 'Deutsch, Du-Form vermeiden, sachlich' : 'English, factual'}) zu den Änderungen ${period.from === period.to ? `am ${period.from}` : `vom ${period.from} bis ${period.to}`}: was im Mittelpunkt stand, was abgeschlossen wurde, was auffällt. Keine Aufzählung, keine Überschrift, nichts erfinden – nur aus der Liste.`,
        listText,
        350,
        aiConn('routine'),
      )
    ).trim().slice(0, 1500);
  } catch (e) {
    console.error('KI-Journal Einleitung', e instanceof Error ? e.message : e);
  }
  if (!intro) intro = lang === 'de' ? `${items.size} Einträge wurden in diesem Zeitraum bearbeitet.` : `${items.size} items changed in this period.`;

  const doc = docOf(intro, sorted, items.size, lang);
  if (!validDescription(doc)) throw new Error('KI-Journal: ungültiges Dokument');
  const refs = sorted.filter((it) => (LINK_KINDS as readonly string[]).includes(it.hit.kind) && it.hit.kind !== 'comment').map((it) => ({ kind: it.hit.kind as LinkKind, id: it.hit.id }));
  return writeEntry({ workspaceId: p.workspaceId, projectId, lead, title: titleOf(period, lang), kind: 'update', occurredOn: period.to, doc, aiPeriod: period.key, refs });
}

const asUser = (u: { id: string; name: string; email: string }) => ({ id: u.id, name: u.name, email: u.email, isInstanceAdmin: false }) as SessionUser;

/** Readers of an entry without area: every member who sees „Allgemein“ (guests included), each with their own search */
async function readersOf(projectId: string, lead: { id: string }, leadCtx: SearchContext): Promise<SearchContext[]> {
  const members = await db.select({ id: s.user.id, name: s.user.name, email: s.user.email, role: s.projectMember.role }).from(s.projectMember).innerJoin(s.user, eq(s.user.id, s.projectMember.userId)).where(eq(s.projectMember.projectId, projectId));
  const readers: SearchContext[] = [];
  for (const m of members) {
    const access = await accessFor(db, projectId, m.id, m.role);
    if (!access.full && !access.general) continue;
    try {
      readers.push(m.id === lead.id ? leadCtx : await searchContext(asUser(m), fullSearchQuery.parse({ project: projectId })));
    } catch {
      /* no longer reachable (expired guest access …) */
    }
  }
  return readers;
}

/** Inserts the AI entry (once per `aiPeriod`) with links to the items it names */
async function writeEntry(e: { workspaceId: string; projectId: string; lead: { id: string; name: string; email: string }; title: string; kind: 'update' | 'decision' | 'insight'; occurredOn: string; doc: DescriptionNode; aiPeriod: string; refs: { kind: LinkKind; id: string }[] }): Promise<boolean> {
  if (!validDescription(e.doc)) throw new Error('KI-Journal: ungültiges Dokument');
  const ctx = { actor: asUser(e.lead), workspaceId: e.workspaceId, projectId: e.projectId, role: 'lead', access: await accessFor(db, e.projectId, e.lead.id, 'lead') };
  const opId = randomUUID();
  return db.transaction(async (tx) => {
    const [row] = await tx.insert(journalEntry).values({ id: randomUUID(), workspaceId: e.workspaceId, projectId: e.projectId, areaId: null, title: e.title.slice(0, 300), kind: e.kind, occurredOn: e.occurredOn, body: descriptionText(e.doc).trim().slice(0, 10000), bodyDoc: e.doc, authorId: null, internal: true, aiPeriod: e.aiPeriod }).onConflictDoNothing().returning();
    if (!row) return false;
    for (const ref of e.refs) {
      try {
        const area = await checkRef(tx, ctx, ref);
        await addLinkTx(tx, ctx, opId, { kind: 'journal', id: row.id }, ref, [null, area.areaId]);
      } catch {
        /* the item is gone or no longer linkable – the line stays */
      }
    }
    const dto = (await journalRepo.dto(tx, [row]))[0]!;
    await emitEvent(tx, { scope: { type: 'project', id: e.projectId }, workspaceId: e.workspaceId, actorId: null, opId, type: 'journal.changed', entityId: row.id, area: null, payload: dto });
    return true;
  });
}

const text = (t: string, href?: string): DescriptionNode => ({ type: 'text', text: t, ...(href ? { marks: [{ type: 'link', attrs: { href } }] } : {}) });
const para = (...content: DescriptionNode[]): DescriptionNode => ({ type: 'paragraph', content });

export function docOf(intro: string, items: Item[], total: number, lang: 'de' | 'en'): DescriptionNode {
  const content: DescriptionNode[] = [para(text(intro))];
  for (const g of ORDER) {
    const list = items.filter((x) => x.group === g);
    if (!list.length) continue;
    content.push({ type: 'heading', attrs: { level: 3 }, content: [text(`${HEADINGS[lang][g]} (${list.length})`)] });
    content.push({
      type: 'bulletList',
      content: list.map((it) => {
        const label = `${it.hit.taskKey ? `${it.hit.taskKey} · ` : ''}${it.hit.title.slice(0, 200)}`;
        const who = [...it.people].slice(0, 4).join(', ');
        const extra = [it.actions.has('commented') ? (lang === 'de' ? 'kommentiert' : 'commented') : '', who].filter(Boolean).join(' · ');
        return { type: 'listItem', content: [para(text(label, it.hit.taskKey && /^[A-Z0-9]+-\d+$/.test(it.hit.taskKey) ? `/a/${it.hit.taskKey}` : undefined), ...(extra ? [text(` – ${extra}`)] : []))] };
      }),
    });
  }
  if (total > items.length) content.push(para(text(lang === 'de' ? `… und ${total - items.length} weitere.` : `… and ${total - items.length} more.`)));
  content.push(para({ type: 'text', text: lang === 'de' ? 'Automatisch erstellt vom KI-Assistenten – nur mit Inhalten, die alle Projektmitglieder sehen dürfen.' : 'Written automatically by the AI assistant – only with items every project member may see.', marks: [{ type: 'italic' }] }));
  return { type: 'doc', content };
}


/* ---------- ADR 0328: an entry right away for important moments ---------- */

const MOMENT_ACTIONS = ['decision-recorded', 'decision-superseded', 'topic-decided'];

/** Every few minutes: decisions and reached milestones since the last look, one entry each */
export async function runAiMoments(): Promise<number> {
  if (!aiConn() || !(await settingsOf()).journal) return 0;
  let written = 0;
  await singleton('ai-journal-moments', async () => {
    const rows = await db.select({ id: s.project.id, workspaceId: s.project.workspaceId, settings: s.project.settings }).from(s.project)
      .where(and(sql`(${s.project.settings}->'aiJournal'->>'events')::boolean is true`, sql`${s.project.archivedAt} is null`));
    if (!rows.length) return;
    const [{ max } = { max: 0 }] = await db.select({ max: sql<number>`coalesce(max(${s.event.id}), 0)::bigint` }).from(s.event);
    for (const p of rows) {
      const setting = (p.settings as { aiJournal?: Setting }).aiJournal!;
      const from = Number(setting.cursor ?? max);
      const events = await db.select().from(s.event).where(and(eq(s.event.scopeType, 'project'), eq(s.event.scopeId, p.id), sql`${s.event.id} > ${from}`, sql`${s.event.id} <= ${Number(max)}`,
        sql`((${s.event.meta}->>'action') in ('decision-recorded','decision-superseded','topic-decided') or (${s.event.type} = 'task.changed' and ${s.event.meta}->>'action' = 'completed'))`)).orderBy(s.event.id).limit(20);
      const next = events.length === 20 ? events.at(-1)!.id : Number(max);
      await db.update(s.project).set({ settings: sql`jsonb_set(${s.project.settings}, '{aiJournal,cursor}', to_jsonb(${next}::bigint))` }).where(eq(s.project.id, p.id));
      if (!events.length || !(await policyAllows(p.workspaceId, 'ai'))) continue;
      const leads = await db.select({ id: s.user.id, name: s.user.name, email: s.user.email, language: s.user.language }).from(s.projectMember).innerJoin(s.user, eq(s.user.id, s.projectMember.userId))
        .where(and(eq(s.projectMember.projectId, p.id), eq(s.projectMember.role, 'lead')));
      const lead = leads.find((l) => l.id === setting.by) ?? leads[0];
      if (!lead) continue;
      for (const e of events) {
        try {
          if (await moment(p.id, p.workspaceId, lead, e, (lead.language ?? config.defaultLanguage) === 'en' ? 'en' : 'de')) written++;
        } catch (err) {
          console.error('KI-Journal Moment', p.id, err instanceof Error ? err.message : err);
        }
      }
    }
  });
  return written;
}

type EventRow = typeof s.event.$inferSelect;

async function moment(projectId: string, workspaceId: string, lead: { id: string; name: string; email: string }, e: EventRow, lang: 'de' | 'en'): Promise<boolean> {
  const action = (e.meta as { action?: string } | null)?.action ?? '';
  const id = e.entityId ?? '';
  let ref: { kind: LinkKind; id: string }, title: string, facts: string[], kind: 'update' | 'decision', href: string | undefined;
  const names = async (ids: (string | null)[]) => {
    const list = ids.filter((x): x is string => !!x);
    return new Map(list.length ? (await db.select({ id: s.user.id, name: s.user.name }).from(s.user).where(inArray(s.user.id, list))).map((u) => [u.id, u.name]) : []);
  };
  if (MOMENT_ACTIONS.slice(0, 2).includes(action)) {
    const [q] = await db.select().from(s.decisionRequest).where(and(eq(s.decisionRequest.id, id), eq(s.decisionRequest.projectId, projectId)));
    if (!q) return false;
    const [r] = await db.select().from(s.decisionRecord).where(eq(s.decisionRecord.requestId, id)).orderBy(sql`${s.decisionRecord.decidedAt} desc`).limit(1);
    if (!r) return false;
    const who = await names([r.decidedBy]);
    ref = { kind: 'decision', id };
    kind = 'decision';
    title = `${lang === 'de' ? 'Entschieden' : 'Decided'}: ${q.question}`;
    facts = [`Frage: ${q.question}`, q.context ? `Hintergrund: ${q.context.slice(0, 1500)}` : '', `Entscheidung: ${r.text.slice(0, 1500)}`, r.rationale ? `Begründung: ${r.rationale.slice(0, 1500)}` : '', `Entschieden von: ${who.get(r.decidedBy ?? '') ?? 'unbekannt'}`, action === 'decision-superseded' ? 'Diese Entscheidung ersetzt eine frühere.' : ''];
  } else if (action === 'topic-decided') {
    const [t] = await db.select().from(s.talkTopic).where(and(eq(s.talkTopic.id, id), eq(s.talkTopic.projectId, projectId)));
    if (!t) return false;
    const who = await names([e.actorId]);
    ref = { kind: 'topic', id };
    kind = 'decision';
    title = `${lang === 'de' ? 'Entschieden' : 'Decided'}: ${t.title}`;
    facts = [`Thema: ${t.title}`, `Worum es ging: ${t.body.replace(/<@[^>]+>/g, '@…').slice(0, 1500)}`, `Entscheidung: ${String((e.meta as { text?: string }).text ?? '').slice(0, 1500)}`, `Festgehalten von: ${who.get(e.actorId ?? '') ?? 'unbekannt'}`];
  } else {
    const [t] = await db.select({ id: s.task.id, title: s.task.title, milestone: s.task.milestone, description: s.task.description, due: s.task.dueDate, number: s.task.number, key: s.project.key }).from(s.task).innerJoin(s.project, eq(s.project.id, s.task.projectId)).where(and(eq(s.task.id, id), eq(s.task.projectId, projectId)));
    if (!t?.milestone) return false;
    const who = await names([e.actorId]);
    const key = t.key ? `${t.key}-${t.number}` : '';
    ref = { kind: 'task', id };
    href = key ? `/a/${key}` : undefined;
    kind = 'update';
    title = `${lang === 'de' ? 'Meilenstein erreicht' : 'Milestone reached'}: ${t.title}`;
    facts = [`Meilenstein${key ? ` ${key}` : ''}: ${t.title}`, t.description ? `Beschreibung: ${t.description.slice(0, 1500)}` : '', t.due ? `Geplant für: ${t.due}` : '', `Abgeschlossen von: ${who.get(e.actorId ?? '') ?? 'unbekannt'}`];
  }
  // only if everyone who reads the journal may see it
  if (!(await allSee(projectId, lead, [ref]))) return false;
  const plain = facts.filter(Boolean).join('\n');
  let intro = '';
  try {
    intro = (await complete(`Du führst das Projektjournal. Halte in 2–4 Sätzen fest, was ${kind === 'decision' ? 'entschieden wurde und warum' : 'mit diesem Meilenstein erreicht ist'} – ${lang === 'de' ? 'Deutsch, sachlich' : 'English, factual'}, nichts erfinden, keine Überschrift, nur aus den Angaben.`, plain, 300, aiConn('routine'))).trim().slice(0, 1500);
  } catch (err) {
    console.error('KI-Journal Moment Text', err instanceof Error ? err.message : err);
  }
  const doc: DescriptionNode = { type: 'doc', content: [
    para(text(intro || plain.split('\n').slice(0, 3).join(' · '))),
    para(text(lang === 'de' ? 'Zum Nachlesen: ' : 'Read more: '), text(title.replace(/^[^:]+: /, ''), href)),
    para({ type: 'text', text: lang === 'de' ? 'Automatisch erstellt vom KI-Assistenten.' : 'Written automatically by the AI assistant.', marks: [{ type: 'italic' }] }),
  ] };
  const day = utcToZoned(e.createdAt, config.timeZone).day;
  return writeEntry({ workspaceId, projectId, lead, title, kind, occurredOn: day, doc, aiPeriod: `moment:${e.id}`, refs: [ref] });
}

/* ---------- ADR 0329: notes of other AI helpers in the journal ---------- */

/** Every reader of area-less journal entries finds each of these items with their own search */
export async function allSee(projectId: string, who: { id: string; name: string; email: string }, refs: { kind: string; id: string }[]): Promise<boolean> {
  if (!refs.length) return true;
  const ctx0 = await searchContext(asUser(who), fullSearchQuery.parse({ project: projectId }));
  const readers = await readersOf(projectId, who, ctx0);
  if (readers.length > MAX_READERS) return false;
  const q = fullSearchQuery.parse({ mode: 'contents', limit: 100 });
  const ids = refs.map((r) => r.id);
  for (const ctx of readers) {
    const found = new Set((await contentRows(ctx, q, undefined, ids)).map((h) => `${h.kind}:${h.id}`));
    if (!refs.every((r) => found.has(`${r.kind}:${r.id}`))) return false;
  }
  return true;
}

/** The project keeps an AI journal (day/week summaries or moments) and the instance and workspace allow it */
export async function journalActive(projectId: string, workspaceId: string): Promise<boolean> {
  const setting = await settingOf(projectId);
  return !!setting && (setting.mode !== 'off' || !!setting.events) && (await allowedNow(workspaceId));
}

/** Writes a note of an AI helper (once per key); false if the journal is off or not everyone may see the items */
export async function writeAiNote(n: { projectId: string; workspaceId: string; actor: { id: string; name: string; email: string }; key: string; title: string; kind: 'update' | 'decision' | 'insight'; paragraphs: string[]; refs: { kind: LinkKind; id: string }[]; check?: { kind: string; id: string }[]; lang: 'de' | 'en'; skipJournalCheck?: boolean }): Promise<boolean> {
  if (!n.skipJournalCheck && !(await journalActive(n.projectId, n.workspaceId))) return false;
  if (!(await allSee(n.projectId, n.actor, n.check ?? n.refs))) return false;
  const doc: DescriptionNode = { type: 'doc', content: [
    ...n.paragraphs.filter(Boolean).map((t) => para(text(t.slice(0, 3000)))),
    para({ type: 'text', text: n.lang === 'de' ? 'Automatisch festgehalten vom KI-Assistenten.' : 'Noted automatically by the AI assistant.', marks: [{ type: 'italic' }] }),
  ] };
  return writeEntry({ workspaceId: n.workspaceId, projectId: n.projectId, lead: n.actor, title: n.title, kind: n.kind as 'update' | 'decision', occurredOn: todayIn(config.timeZone), doc, aiPeriod: n.key, refs: n.refs });
}

/** Every reader of area-less journal entries passes this check of their access (e.g. sees a tool and an area) */
export async function allReaders(projectId: string, pass: (access: Awaited<ReturnType<typeof accessFor>>) => boolean): Promise<boolean> {
  const members = await db.select({ id: s.projectMember.userId, role: s.projectMember.role }).from(s.projectMember).where(eq(s.projectMember.projectId, projectId));
  for (const m of members) {
    const access = await accessFor(db, projectId, m.id, m.role);
    if (!access.full && !access.general) continue;
    if (!pass(access)) return false;
  }
  return true;
}
