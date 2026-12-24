/*
 * ADR 0332: Lobby-Widgets – Anordnung je Person (Vorgabe der Arbeitsgruppe), Aufgaben und Termine der Arbeitsgruppe,
 * tägliche Begrüßung (KI nur mit Freigabe, sonst nach Regeln) und ein Projektvorschlag für abgelegte Dateien.
 * Alles liest nur, was die Person ohnehin sieht (Suchkontext mit ihren Rechten).
 */
import { and, eq, gte, inArray, isNull, lt, sql } from 'drizzle-orm';
import { addDays, todayIn, weekday } from '@werft/domain';
import {
  fullSearchQuery,
  lobbyLayoutSchema,
  type LobbyDropSuggestDto,
  type LobbyEventDto,
  type LobbyEventsDto,
  type LobbyGreetingDto,
  type LobbyLayout,
  type LobbyLayoutDto,
  type LobbyNewsSummaryDto,
  type LobbyNoteDto,
  type LobbyWaitingDto,
  type LobbyTaskDto,
  type LobbyTasksDto,
  type SearchContentHit,
} from '@werft/contracts';
import { config } from '../../app/config.js';
import type { SessionUser } from '../../app/context.js';
import { forbidden, notFound, versionConflict } from '../../app/errors.js';
import { audit } from '../../platform/audit.js';
import { db, schema as s } from '../../platform/db/index.js';
import { currentLanguage } from '../../platform/i18n/index.js';
import { stageOf } from '../access/service.js';
import { aiConn, complete } from '../ai/client.js';
import { policyAllows } from '../policies/rules.js';
import { activityRows, contentRows } from '../search/repository.js';
import { KIND_DE, verbOf } from '../ai/assistant.js';
import { searchContext, type SearchContext } from '../search/policy.js';
import { requireWorkspace } from '../workspaces/policy.js';
import { lobbyGreeting, lobbyLayout, lobbyNote } from './schema.js';

const EMPTY: LobbyLayout = { widgets: [], aiGreeting: false };
const today = () => todayIn(config.timeZone);

async function aiHere(workspaceId: string, role: string) {
  return !!aiConn('routine') && role !== 'guest' && (await policyAllows(workspaceId, 'ai'));
}

/** gespeicherte Anordnungen können ältere Formen haben – nur Gültiges zurückgeben */
function clean(raw: unknown): LobbyLayout | null {
  const r = lobbyLayoutSchema.safeParse(raw);
  return r.success ? r.data : null;
}

async function ownLayout(userId: string, workspaceId: string) {
  const [row] = await db.select({ layout: lobbyLayout.layout }).from(lobbyLayout).where(and(eq(lobbyLayout.userId, userId), eq(lobbyLayout.workspaceId, workspaceId)));
  return row ? clean(row.layout) : null;
}

export async function layoutDto(actor: SessionUser, workspaceId: string): Promise<LobbyLayoutDto> {
  const { workspace, role } = await requireWorkspace(actor, workspaceId, 'guest');
  const own = await ownLayout(actor.id, workspaceId);
  const def = clean((workspace.settings as { lobby?: unknown }).lobby);
  const ai = await aiHere(workspaceId, role);
  const layout = own ?? def ?? EMPTY;
  return { layout: { ...layout, aiGreeting: layout.aiGreeting && ai }, source: own ? 'own' : def ? 'workspace' : 'none', canSetDefault: role === 'admin', hasDefault: !!def, ai };
}

export async function saveLayout(actor: SessionUser, workspaceId: string, layout: LobbyLayout) {
  await requireWorkspace(actor, workspaceId, 'guest');
  await db
    .insert(lobbyLayout)
    .values({ userId: actor.id, workspaceId, layout })
    .onConflictDoUpdate({ target: [lobbyLayout.userId, lobbyLayout.workspaceId], set: { layout, updatedAt: new Date() } });
  // eine geänderte Einstellung zur KI-Begrüßung wirkt sofort
  await db.delete(lobbyGreeting).where(and(eq(lobbyGreeting.userId, actor.id), eq(lobbyGreeting.workspaceId, workspaceId)));
  return layoutDto(actor, workspaceId);
}

export async function resetLayout(actor: SessionUser, workspaceId: string) {
  await requireWorkspace(actor, workspaceId, 'guest');
  await db.delete(lobbyLayout).where(and(eq(lobbyLayout.userId, actor.id), eq(lobbyLayout.workspaceId, workspaceId)));
  await db.delete(lobbyGreeting).where(and(eq(lobbyGreeting.userId, actor.id), eq(lobbyGreeting.workspaceId, workspaceId)));
  return layoutDto(actor, workspaceId);
}

/** Vorgabe für alle, die nichts Eigenes eingerichtet haben (nur Verwaltung der Arbeitsgruppe); null = keine Vorgabe */
export async function saveDefault(actor: SessionUser, workspaceId: string, layout: LobbyLayout | null) {
  const { role } = await requireWorkspace(actor, workspaceId, 'admin');
  if (role !== 'admin') throw forbidden('Das dürfen nur Administratorinnen und Administratoren des Workspaces.');
  await db
    .update(s.workspace)
    .set({ settings: layout ? sql`${s.workspace.settings} || ${JSON.stringify({ lobby: layout })}::jsonb` : sql`${s.workspace.settings} - 'lobby'` })
    .where(eq(s.workspace.id, workspaceId));
  await audit(db, { action: 'workspace.lobby.default', actorId: actor.id, workspaceId, detail: { widgets: layout?.widgets.length ?? 0 } });
  return layoutDto(actor, workspaceId);
}

/* ---------- Daten der Widgets ---------- */

async function scope(actor: SessionUser, workspaceId: string, project?: string): Promise<SearchContext> {
  await requireWorkspace(actor, workspaceId, 'guest');
  const ctx = await searchContext(actor, fullSearchQuery.parse({ workspace: workspaceId }));
  return project ? { ...ctx, projects: ctx.projects.filter((p) => p.project.id === project) } : ctx;
}

const q = (o: Record<string, unknown>) => fullSearchQuery.parse({ mode: 'contents', dateField: 'due', ...o });

export async function tasks(actor: SessionUser, workspaceId: string, o: { who: 'me' | 'all'; when: 'overdue' | 'today' | 'week' | 'open'; project?: string; limit: number }): Promise<LobbyTasksDto> {
  const ctx = await scope(actor, workspaceId, o.project);
  if (!ctx.projects.length) return { items: [], more: false };
  const day = today();
  const to = o.when === 'overdue' ? addDays(day, -1) : o.when === 'today' ? day : o.when === 'week' ? addDays(day, 6) : undefined;
  const hits = await contentRows(ctx, q({ kind: 'task', state: 'open', ...(o.who === 'me' ? { person: 'me', relation: 'responsible' } : {}), ...(to ? { to } : {}), limit: 60 }));
  if (!hits.length) return { items: [], more: false };
  const rows = await db.select({ id: s.task.id, due: s.task.dueDate, milestone: s.task.milestone }).from(s.task).where(inArray(s.task.id, hits.map((h) => h.id)));
  const byId = new Map(rows.map((r) => [r.id, r]));
  const role = new Map(ctx.projects.map((p) => [p.project.id, p]));
  const items: LobbyTaskDto[] = hits
    .map((h) => {
      const r = byId.get(h.id);
      const p = role.get(h.projectId);
      const stage = stageOf(p?.access);
      return { id: h.id, title: h.title, taskKey: h.taskKey, projectId: h.projectId, projectName: h.projectName, due: r?.due ?? null, milestone: !!r?.milestone, canComplete: stage === 'edit' || stage === 'execute' };
    })
    // ohne Datum nur bei „alle offenen“; nach Fälligkeit, Undatiertes zuletzt
    .filter((x) => (to ? !!x.due && x.due <= to : true))
    .sort((a, b) => (a.due ?? '9999') .localeCompare(b.due ?? '9999') || a.title.localeCompare(b.title));
  return { items: items.slice(0, o.limit), more: items.length > o.limit };
}

export async function events(actor: SessionUser, workspaceId: string, days: number, project?: string): Promise<LobbyEventsDto> {
  const ctx = await scope(actor, workspaceId, project);
  const day = today();
  if (!ctx.projects.length) return { items: [], today: day };
  const until = addDays(day, days - 1);
  const ids = ctx.projects.map((p) => p.project.id);
  const [evHits, msHits, running] = await Promise.all([
    contentRows(ctx, q({ kind: 'event', from: day, to: until, limit: 60 })),
    contentRows(ctx, q({ kind: 'task', state: 'open', from: day, to: until, limit: 100 })),
    db.select({ id: s.projectEvent.id }).from(s.projectEvent).where(and(inArray(s.projectEvent.projectId, ids), lt(s.projectEvent.startDay, day), gte(s.projectEvent.endDay, day), isNull(s.projectEvent.cancelledAt))).limit(20),
  ]);
  let evs: SearchContentHit[] = evHits;
  if (running.length) evs = [...(await contentRows(ctx, fullSearchQuery.parse({ mode: 'contents', kind: 'event', limit: 20 }), undefined, running.map((r) => r.id))), ...evs];
  const [evRows, msRows] = await Promise.all([
    evs.length ? db.select({ id: s.projectEvent.id, day: s.projectEvent.startDay, end: s.projectEvent.endDay, allDay: s.projectEvent.allDay, at: s.projectEvent.startAt, cancelled: s.projectEvent.cancelledAt }).from(s.projectEvent).where(inArray(s.projectEvent.id, evs.map((h) => h.id))) : [],
    msHits.length ? db.select({ id: s.task.id, due: s.task.dueDate, milestone: s.task.milestone }).from(s.task).where(inArray(s.task.id, msHits.map((h) => h.id))) : [],
  ]);
  const eMap = new Map(evRows.map((e) => [e.id, e]));
  const mMap = new Map(msRows.map((m) => [m.id, m]));
  const time = (at: Date | null) => (at ? new Intl.DateTimeFormat('de-DE', { hour: '2-digit', minute: '2-digit', timeZone: config.timeZone }).format(at) : null);
  const seen = new Set<string>();
  const items: LobbyEventDto[] = [];
  for (const h of evs) {
    const e = eMap.get(h.id);
    if (!e?.day || e.cancelled || seen.has(h.id)) continue;
    seen.add(h.id);
    items.push({ kind: 'event', id: h.id, title: h.title, projectId: h.projectId, projectName: h.projectName, day: e.day < day ? day : e.day, end: e.end && e.end > e.day ? e.end : null, time: e.allDay ? null : time(e.at), taskKey: null });
  }
  for (const h of msHits) {
    const m = mMap.get(h.id);
    if (!m?.milestone || !m.due) continue;
    items.push({ kind: 'milestone', id: h.id, title: h.title, projectId: h.projectId, projectName: h.projectName, day: m.due, end: null, time: null, taskKey: h.taskKey });
  }
  items.sort((a, b) => a.day.localeCompare(b.day) || (a.time ?? '').localeCompare(b.time ?? '') || a.title.localeCompare(b.title));
  return { items: items.slice(0, 40), today: day };
}

/* ---------- Begrüßung ---------- */

interface Facts {
  first: string;
  part: 'morning' | 'day' | 'evening';
  overdue: { title: string; project: string }[];
  dueToday: { title: string; project: string }[];
  next: { title: string; project: string; day: string; time: string | null } | null;
  projects: number;
}

async function facts(actor: SessionUser, workspaceId: string): Promise<Facts> {
  const [mine, ev] = await Promise.all([tasks(actor, workspaceId, { who: 'me', when: 'today', limit: 20 }), events(actor, workspaceId, 3)]);
  const day = today();
  const h = Number(new Intl.DateTimeFormat('de-DE', { hour: 'numeric', hour12: false, timeZone: config.timeZone }).format(new Date()));
  const ctx = await scope(actor, workspaceId);
  return {
    first: actor.name.split(/\s+/)[0] ?? actor.name,
    part: h < 11 ? 'morning' : h < 17 ? 'day' : 'evening',
    overdue: mine.items.filter((x) => x.due && x.due < day).map((x) => ({ title: x.title, project: x.projectName })),
    dueToday: mine.items.filter((x) => x.due === day).map((x) => ({ title: x.title, project: x.projectName })),
    next: ev.items.find((x) => x.kind === 'event') ? (({ title, projectName, day: d, time: tm }) => ({ title, project: projectName, day: d, time: tm }))(ev.items.find((x) => x.kind === 'event')!) : null,
    projects: ctx.projects.filter((p) => !p.project.archivedAt && !p.project.settings?.template).length,
  };
}

/** Ohne KI: ein Satz nach festen Regeln aus denselben Fakten (die Begrüßung mit Namen steht in der Lobby schon darüber) */
export function plainGreeting(f: Facts, lang: 'de' | 'en', day: string): string {
  const when = (d: string) => (d === day ? (lang === 'de' ? 'heute' : 'today') : d === addDays(day, 1) ? (lang === 'de' ? 'morgen' : 'tomorrow') : d);
  const parts: string[] = [];
  if (f.overdue.length) parts.push(lang === 'de' ? `${f.overdue.length === 1 ? 'Eine Aufgabe ist' : `${f.overdue.length} Aufgaben sind`} überfällig` : `${f.overdue.length} task${f.overdue.length === 1 ? ' is' : 's are'} overdue`);
  if (f.dueToday.length) parts.push(lang === 'de' ? `heute ${f.dueToday.length === 1 ? `ist „${f.dueToday[0]!.title}“` : `sind ${f.dueToday.length} Aufgaben`} fällig` : `${f.dueToday.length === 1 ? `“${f.dueToday[0]!.title}” is` : `${f.dueToday.length} tasks are`} due today`);
  if (f.next) parts.push(lang === 'de' ? `${when(f.next.day)}${f.next.time ? ` um ${f.next.time}` : ''} steht „${f.next.title}“ an` : `“${f.next.title}” is ${when(f.next.day)}${f.next.time ? ` at ${f.next.time}` : ''}`);
  if (!parts.length) return lang === 'de' ? 'Für dich steht gerade nichts Dringendes an.' : 'Nothing urgent for you right now.';
  const text = parts.join(', ');
  return `${text.charAt(0).toUpperCase()}${text.slice(1)}.`;
}

export async function greeting(actor: SessionUser, workspaceId: string): Promise<LobbyGreetingDto> {
  const { role } = await requireWorkspace(actor, workspaceId, 'guest');
  const lang = currentLanguage() === 'en' ? 'en' : 'de';
  const day = today();
  const [cached] = await db.select().from(lobbyGreeting).where(and(eq(lobbyGreeting.userId, actor.id), eq(lobbyGreeting.workspaceId, workspaceId), eq(lobbyGreeting.lang, lang)));
  if (cached && cached.day === day) return { text: cached.text, ai: cached.ai };
  const f = await facts(actor, workspaceId);
  const layout = (await layoutDto(actor, workspaceId)).layout;
  let text = plainGreeting(f, lang, day);
  let ai = false;
  const c = aiConn('routine');
  if (layout.aiGreeting && c && (await aiHere(workspaceId, role))) {
    const list = (xs: { title: string; project: string }[]) => xs.slice(0, 4).map((x) => `„${x.title}“ (${x.project})`).join(', ') || '–';
    const factText = [
      `Name: ${f.first}`,
      `Tageszeit: ${f.part === 'morning' ? 'Morgen' : f.part === 'day' ? 'Tag' : 'Abend'}, ${weekday(day)} (Wochentag 1=Mo), Datum ${day}`,
      `Laufende Projekte in dieser Arbeitsgruppe: ${f.projects}`,
      `Eigene überfällige Aufgaben (${f.overdue.length}): ${list(f.overdue)}`,
      `Eigene heute fällige Aufgaben (${f.dueToday.length}): ${list(f.dueToday)}`,
      `Nächster Termin: ${f.next ? `„${f.next.title}“ (${f.next.project}) am ${f.next.day}${f.next.time ? ` um ${f.next.time}` : ''}` : '–'}`,
    ].join('\n');
    const system =
      lang === 'de'
        ? 'Du schreibst die persönliche Zeile unter der Begrüßung („Hallo, Name“ steht schon darüber) in der Projekt-Übersicht einer Person. 1–2 kurze, freundliche Sätze auf Deutsch in Du-Form, passend zur Tageszeit: das Wichtigste für heute aus den Fakten, gern mit einem leichten, persönlichen Ton. Keine erneute Begrüßung, nichts erfinden, keine Ratschläge, keine Emojis, keine Aufzählung, höchstens 220 Zeichen.'
        : 'You write the personal line below the greeting (“Hello, name” is already shown above) in the project overview of a person. 1–2 short, friendly sentences in English fitting the time of day: the most important thing for today from the facts, in a light personal tone. No second greeting, invent nothing, no advice, no emojis, no lists, at most 220 characters.';
    try {
      const out = (await complete(system, factText, 200, c)).replace(/\s+/g, ' ').replace(/^["„“]|["“”]$/g, '').trim();
      if (out.length >= 10) {
        text = out.slice(0, 300);
        ai = true;
      }
      await audit(db, { action: 'ai.greeting', actorId: actor.id, workspaceId, detail: { host: new URL(c.baseUrl).host, model: c.model, ok: ai } });
    } catch (err) {
      console.error('Lobby-Begrüßung', err instanceof Error ? err.message : err);
    }
  }
  await db
    .insert(lobbyGreeting)
    .values({ userId: actor.id, workspaceId, lang, day, text, ai })
    .onConflictDoUpdate({ target: [lobbyGreeting.userId, lobbyGreeting.workspaceId, lobbyGreeting.lang], set: { day, text, ai, createdAt: new Date() } });
  return { text, ai };
}

/* ---------- Ablage: wohin mit den Dateien? ---------- */

const words = (x: string) => x.toLocaleLowerCase().normalize('NFD').replace(/[̀-ͯ]/g, '').split(/[^a-z0-9äöüß]+/).filter((w) => w.length >= 3);

export async function suggestProject(actor: SessionUser, workspaceId: string, names: string[]): Promise<LobbyDropSuggestDto> {
  const { role } = await requireWorkspace(actor, workspaceId, 'guest');
  const ctx = await scope(actor, workspaceId);
  const targets = ctx.projects.filter((p) => !p.project.archivedAt && !p.project.settings?.template && (!p.project.settings?.tools || p.project.settings.tools.includes('files')) && ['edit', 'execute'].includes(stageOf(p.access)));
  if (!targets.length) return { projectId: null, reason: null, model: '' };
  // ohne KI: Wortüberschneidung zwischen Dateinamen und Projektnamen
  const fileWords = new Set(names.flatMap(words));
  const scored = targets.map((p) => ({ p, n: words(p.project.name).filter((w) => fileWords.has(w)).length })).sort((a, b) => b.n - a.n);
  const plain: LobbyDropSuggestDto = { projectId: scored[0]!.n > 0 ? scored[0]!.p.project.id : null, reason: null, model: '' };
  const c = aiConn('routine');
  if (!c || !(await aiHere(workspaceId, role))) return plain;
  const list = targets.slice(0, 40).map((p, i) => `${i + 1}. ${p.project.name}${p.project.settings?.purpose ? ` – ${p.project.settings.purpose.slice(0, 120)}` : ''}`);
  const system =
    'Ordne Dateien dem passendsten Projekt zu. Antworte nur als JSON {"n": Nummer oder null, "reason": "ein kurzer Satz auf Deutsch"}. null, wenn keins erkennbar passt. Nur aus Dateinamen und Projektliste schließen.';
  try {
    const raw = await complete(system, `Dateien:\n${names.join('\n')}\n\nProjekte:\n${list.join('\n')}`, 120, c);
    const m = /\{[\s\S]*\}/.exec(raw);
    const j = m ? (JSON.parse(m[0]) as { n?: unknown; reason?: unknown }) : null;
    const n = typeof j?.n === 'number' ? Math.round(j.n) : null;
    const hit = n && n >= 1 && n <= Math.min(40, targets.length) ? targets[n - 1]! : null;
    await audit(db, { action: 'ai.dropSuggest', actorId: actor.id, workspaceId, detail: { host: new URL(c.baseUrl).host, model: c.model, files: names.length, hit: !!hit } });
    return { projectId: hit?.project.id ?? plain.projectId, reason: hit && typeof j?.reason === 'string' ? j.reason.slice(0, 200) : null, model: c.model };
  } catch {
    return plain;
  }
}

/* ---------- Stufe 2 (ADR 0333): wartet auf dich, Neuigkeiten mit KI, gemeinsamer Notizzettel ---------- */

export async function waiting(actor: SessionUser, workspaceId: string, project?: string): Promise<LobbyWaitingDto> {
  const ctx = await scope(actor, workspaceId, project);
  if (!ctx.projects.length) return { items: [] };
  const ids = ctx.projects.map((p) => p.project.id);
  const byProject = new Map(ctx.projects.map((p) => [p.project.id, p.project.name]));
  const [decHits, pollHits, approvals] = await Promise.all([
    contentRows(ctx, fullSearchQuery.parse({ mode: 'contents', kind: 'decision', person: 'me', relation: 'responsible', limit: 40 })),
    contentRows(ctx, fullSearchQuery.parse({ mode: 'contents', kind: 'poll', limit: 40 })),
    db.select({ id: s.approval.id, kind: s.approval.targetKind, targetId: s.approval.targetId, title: s.approval.title, projectId: s.approval.projectId, due: s.approval.dueDate }).from(s.approval).where(and(eq(s.approval.approverId, actor.id), eq(s.approval.state, 'pending'), inArray(s.approval.projectId, ids))).limit(40),
  ]);
  const [decRows, pollRows, voted] = await Promise.all([
    decHits.length ? db.select({ id: s.decisionRequest.id, due: s.decisionRequest.dueDate, state: s.decisionRequest.state }).from(s.decisionRequest).where(inArray(s.decisionRequest.id, decHits.map((h) => h.id))) : [],
    pollHits.length ? db.select({ id: s.poll.id, deadline: s.poll.deadline, state: s.poll.state }).from(s.poll).where(inArray(s.poll.id, pollHits.map((h) => h.id))) : [],
    pollHits.length ? db.select({ id: s.pollVote.pollId }).from(s.pollVote).where(and(eq(s.pollVote.userId, actor.id), inArray(s.pollVote.pollId, pollHits.map((h) => h.id)))) : [],
  ]);
  const dMap = new Map(decRows.map((d) => [d.id, d]));
  const pMap = new Map(pollRows.map((p) => [p.id, p]));
  const mine = new Set(voted.map((v) => v.id));
  const items: LobbyWaitingDto['items'] = [];
  for (const h of decHits) {
    const d = dMap.get(h.id);
    if (d?.state === 'open') items.push({ kind: 'decision', id: h.id, title: h.title, projectId: h.projectId, projectName: h.projectName, due: d.due, hit: h });
  }
  for (const h of pollHits) {
    const p = pMap.get(h.id);
    if (p?.state === 'open' && !mine.has(h.id)) items.push({ kind: 'poll', id: h.id, title: h.title, projectId: h.projectId, projectName: h.projectName, due: p.deadline, hit: h });
  }
  // Freigaben: um Abnahme gebeten wurde genau diese Person – der Inhalt muss für sie trotzdem sichtbar sein
  const targets = approvals.length ? await contentRows(ctx, fullSearchQuery.parse({ mode: 'contents', limit: 100 }), undefined, approvals.map((a) => a.targetId)) : [];
  for (const a of approvals) {
    const hit = targets.find((x) => x.id === a.targetId && x.kind === a.kind);
    if (hit) items.push({ kind: 'approval', id: a.id, title: a.title, projectId: a.projectId, projectName: byProject.get(a.projectId) ?? hit.projectName, due: a.due, hit });
  }
  items.sort((a, b) => (a.due ?? '9999').localeCompare(b.due ?? '9999') || a.title.localeCompare(b.title));
  return { items: items.slice(0, 30) };
}

export async function newsSummary(actor: SessionUser, workspaceId: string, days: number): Promise<LobbyNewsSummaryDto> {
  const { role } = await requireWorkspace(actor, workspaceId, 'guest');
  const c = aiConn('routine');
  if (!c || !(await aiHere(workspaceId, role))) throw forbidden('KI ist hier nicht verfügbar.');
  const ctx = await scope(actor, workspaceId);
  const from = addDays(today(), -days);
  const rows = (await activityRows(ctx, fullSearchQuery.parse({ mode: 'activities', from, limit: 100 }))).filter((r) => r.actorId !== actor.id);
  if (!rows.length) return { text: currentLanguage() === 'en' ? 'Nothing new from others in this period.' : 'In diesem Zeitraum hat sich bei den anderen nichts getan.', count: 0, model: c.model };
  const lines = rows.slice(0, 60).map((r) => `${r.createdAt.slice(0, 10)} · ${r.actorName ?? 'Werft'}: ${verbOf(r.meta.action)} – ${KIND_DE[r.kind] ?? r.kind}${r.meta.title ? ` „${String(r.meta.title).slice(0, 120)}“` : ''} · Projekt ${r.projectName}`);
  const system =
    currentLanguage() === 'en'
      ? 'Summarise in English, in 2–4 short sentences, what others changed in this workgroup: what stands out, what was finished, which projects were busiest. Only from the list, no advice, no lists.'
      : 'Fasse auf Deutsch in 2–4 kurzen Sätzen zusammen, was andere in dieser Arbeitsgruppe geändert haben: was auffällt, was abgeschlossen wurde, in welchen Projekten am meisten los war. Nur aus der Liste, keine Ratschläge, keine Aufzählung.';
  const text = (await complete(system, `Zeitraum: seit ${from}\nÄnderungen (${rows.length}${rows.length >= 100 ? '+' : ''}):\n${lines.join('\n')}`, 400, c)).replace(/\*\*/g, '').trim();
  await audit(db, { action: 'ai.lobbyNews', actorId: actor.id, workspaceId, detail: { host: new URL(c.baseUrl).host, model: c.model, rows: rows.length } });
  return { text: text.slice(0, 1200), count: rows.length, model: c.model };
}

async function noteAccess(actor: SessionUser, workspaceId: string) {
  const { role } = await requireWorkspace(actor, workspaceId, 'guest');
  if (role === 'guest') throw notFound();
}

export async function getNote(actor: SessionUser, workspaceId: string): Promise<LobbyNoteDto> {
  await noteAccess(actor, workspaceId);
  const [row] = await db.select({ text: lobbyNote.text, version: lobbyNote.version, updatedAt: lobbyNote.updatedAt, by: s.user.name }).from(lobbyNote).leftJoin(s.user, eq(s.user.id, lobbyNote.updatedBy)).where(eq(lobbyNote.workspaceId, workspaceId));
  return { text: row?.text ?? '', version: row?.version ?? 0, updatedBy: row?.by ?? null, updatedAt: row?.updatedAt?.toISOString() ?? null, canEdit: true };
}

export async function saveNote(actor: SessionUser, workspaceId: string, input: { text: string; expectedVersion: number }): Promise<LobbyNoteDto> {
  await noteAccess(actor, workspaceId);
  const text = input.text.replace(/\r\n/g, '\n');
  const done =
    input.expectedVersion === 0
      ? await db.insert(lobbyNote).values({ workspaceId, text, updatedBy: actor.id }).onConflictDoNothing().returning({ v: lobbyNote.version })
      : await db.update(lobbyNote).set({ text, version: sql`${lobbyNote.version} + 1`, updatedBy: actor.id, updatedAt: new Date() }).where(and(eq(lobbyNote.workspaceId, workspaceId), eq(lobbyNote.version, input.expectedVersion))).returning({ v: lobbyNote.version });
  if (!done.length) throw versionConflict(await getNote(actor, workspaceId));
  return getNote(actor, workspaceId);
}
