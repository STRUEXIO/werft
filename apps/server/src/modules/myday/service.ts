import { and, eq, gt, gte, inArray, isNotNull, isNull, lt, lte, ne, or, sql } from 'drizzle-orm';
import { normalizeMyDayPrefs, type MyDayAgendaItemDto, type MyDayBlocksDto, type MyDayDto, type MyDayPrefs, type MyDayWaitingDto, type MyTaskDto, type TaskDto } from '@werft/contracts';
import { addDays, toolVisible, utcToZoned, zonedToUtc } from '@werft/domain';
import { toolViewer } from '../projects/repository.js';
import type { SessionUser } from '../../app/context.js';
import { db, schema } from '../../platform/db/index.js';
import { lastSeq, notifyInbox } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { list as notifications } from '../notifications/service.js';
import * as taskRepo from '../tasks/repository.js';
import { accessFor, crossTaskCondition, ctxSees, restrictedProjects, type Access } from '../access/service.js';
import { pending as pendingApprovals } from '../approvals/service.js';
import { waitingFor as decisionsForMe } from '../decisions/service.js';
import { recent as recentItems } from '../recent/service.js';
import { currentRequest } from '../../platform/request.js';
import { apiOpenWorkspace, policyAllows } from '../policies/rules.js';

const { project, projectMember, workspaceMember, task, taskAssignee, taskList, myDay, userDayPrefs } = schema;

/** Gültige IANA-Zeitzone oder die der Instanz */
export function zoneOr(tz: string | undefined, fallback: string): string {
  if (!tz || tz.length > 64) return fallback;
  try {
    new Intl.DateTimeFormat('en', { timeZone: tz });
    return tz;
  } catch {
    return fallback;
  }
}

/**
 * Mein Tag (Paket P7, Konzept „Mein Tag“): offene Aufgaben aus allen sichtbaren Projekten, die mir zugewiesen oder
 * von mir vorgemerkt sind, dazu heute Erledigtes und ungelesene Erwähnungen. Struktur und Cursor werden in EINER
 * Transaktion gelesen, damit das Live-Abo nichts verpasst. Archivierte Projekte bleiben draußen.
 */
/**
 * ADR 0374: a CalDAV password sees only its workspace (and, unless set to „all“, only its chosen projects);
 * an API or MCP access sees nothing from a workspace that switched API access off.
 */
async function allowedForAccess<T extends { id: string; workspaceId: string }>(rows: T[]): Promise<T[]> {
  const r = currentRequest();
  if (r?.via === 'caldav') {
    if (r.myDayScope === 'off') return [];
    return rows.filter((p) => p.workspaceId === r.workspaceScope && (r.myDayScope === 'all' || !!r.projectScope?.includes(p.id)));
  }
  if (r?.via === 'api' || r?.via === 'mcp') {
    const ok = new Map<string, boolean>();
    for (const w of new Set(rows.map((p) => p.workspaceId))) ok.set(w, await policyAllows(w, 'apiTokens'));
    return rows.filter((p) => ok.get(p.workspaceId));
  }
  return rows;
}

export async function myDayOf(user: SessionUser, timeZone: string): Promise<MyDayDto> {
  const result = await db.transaction(
    async (tx) => {
      const scoped = await tx
        .select({ id: project.id, name: project.name, key: project.key, color: project.color, workspaceId: project.workspaceId })
        .from(project)
        .innerJoin(projectMember, and(eq(projectMember.projectId, project.id), eq(projectMember.userId, user.id)))
        .innerJoin(workspaceMember, and(eq(workspaceMember.workspaceId, project.workspaceId), eq(workspaceMember.userId, user.id), eq(workspaceMember.suspended, false)))
        // Vorlagen (ADR 0062): Aufgaben eines Vorlagenprojekts sind keine Arbeit für heute
        .where(and(isNull(project.archivedAt), sql`coalesce((${project.settings}->>'template')::boolean, false) = false`));
      // ADR 0374: CalDAV and API access only see the projects their access and the workspace rules allow
      const projects = (await allowedForAccess(scoped)).map(({ workspaceId: _w, ...p }) => p);
      const ids = projects.map((p) => p.id);
      if (!ids.length) return { projects: [], items: [], doneToday: [] as MyTaskDto[] };
      // Zugriffsbereich (P15): Vorgemerktes aus inzwischen verborgenen Bereichen bleibt draußen
      const visible = crossTaskCondition(await restrictedProjects(tx, user.id), task.projectId, task.id, task.areaId);
      const mine = sql`(exists (select 1 from ${taskAssignee} a where a.task_id = ${task.id} and a.user_id = ${user.id})
        or exists (select 1 from ${myDay} d where d.task_id = ${task.id} and d.user_id = ${user.id}))`;
      const open = await tx
        .select()
        .from(task)
        .where(and(inArray(task.projectId, ids), isNull(task.archivedAt), isNull(task.completedAt), mine, visible))
        .limit(500);
      const done = await tx
        .select()
        .from(task)
        .where(
          and(
            inArray(task.projectId, ids),
            isNull(task.archivedAt),
            sql`${task.completedAt} >= (date_trunc('day', now() at time zone ${timeZone}) at time zone ${timeZone})`,
            mine,
            visible,
          ),
        )
        .limit(200);
      const pinRows = await tx.select({ taskId: myDay.taskId, rank: myDay.rank, forDay: myDay.forDay, createdAt: myDay.createdAt }).from(myDay).where(eq(myDay.userId, user.id));
      const pins = new Map(pinRows.map((r) => [r.taskId, r]));
      const lists = await tx
        .select({ id: taskList.id, projectId: taskList.projectId, name: taskList.name })
        .from(taskList)
        .where(and(inArray(taskList.projectId, ids), isNull(taskList.archivedAt)));
      const perProject = new Map<string, number>();
      for (const l of lists) perProject.set(l.projectId, (perProject.get(l.projectId) ?? 0) + 1);
      const multi = new Set([...perProject].filter(([, n]) => n > 1).map(([pid]) => pid));
      const listName = new Map(lists.map((l) => [l.id, l.name]));
      // Unteraufgaben zeigen in Mein Tag, wozu sie gehören (Paket P8)
      const parentIds = [...new Set([...open, ...done].map((r) => r.parentId).filter((x): x is string => !!x))];
      const parents = parentIds.length ? await tx.select({ id: task.id, title: task.title }).from(task).where(inArray(task.id, parentIds)) : [];
      const parentTitle = new Map(parents.map((p) => [p.id, p.title]));
      const enrich = (t: TaskDto & { parentId?: string | null }): MyTaskDto => ({
        ...t,
        pinned: pins.has(t.id),
        pinnedFor: pins.get(t.id)?.forDay ?? null,
        // Reihenfolge des Fokus: eigene Rangfolge, sonst Zeitpunkt des Vormerkens
        pinRank: pins.get(t.id)?.rank ?? null,
        pinnedAt: pins.get(t.id)?.createdAt.toISOString() ?? null,
        listName: multi.has(t.projectId) ? (listName.get(t.listId) ?? null) : null,
        parentTitle: t.parentId ? (parentTitle.get(t.parentId) ?? null) : null,
      });
      const withCursor = [];
      for (const p of projects) withCursor.push({ ...p, cursor: await lastSeq(tx, { type: 'project', id: p.id }) });
      return {
        projects: withCursor,
        items: (await taskRepo.taskDtos(tx, open)).map(enrich),
        doneToday: (await taskRepo.taskDtos(tx, done)).map(enrich),
      };
    },
    { isolationLevel: 'repeatable read', accessMode: 'read only' },
  );
  const via = currentRequest()?.via;
  const limited = via === 'caldav' || via === 'api' || via === 'mcp';
  const reachable = new Set(result.projects.map((p) => p.id));
  // Nur Projekte, in denen etwas für mich liegt, abonniert der Browser
  const used = new Set([...result.items, ...result.doneToday].map((t) => t.projectId));
  const mentions = (await notifications(user.id, { limit: 30 })).items.filter((n) => n.kind === 'mention' && !n.readAt && (!limited || reachable.has(n.projectId))).slice(0, 10);
  return { projects: result.projects.filter((p) => used.has(p.id)), items: result.items, doneToday: result.doneToday, mentions };
}

/** Vormerken / entfernen – persönlich, ohne Projekt-Ereignis; andere Tabs derselben Person erfahren es über den Eingang */
export async function setMyDay(user: SessionUser, ctx: { workspaceId: string; projectId: string }, taskId: string, input: { opId: string; on: boolean; forDay?: string | null }) {
  const { opId, ...request } = input;
  return runOperation<{ pinned: boolean }>({ scope: ctx.workspaceId, actorId: user.id, opId, kind: 'task.myday', request: { taskId, ...request } }, 200, async (tx) => {
    // AF16: „für morgen“ setzt den Tag; erneutes Vormerken für heute holt die Aufgabe in den Fokus
    if (input.on)
      await tx
        .insert(myDay)
        .values({ userId: user.id, projectId: ctx.projectId, taskId, forDay: input.forDay ?? null })
        .onConflictDoUpdate({ target: [myDay.userId, myDay.taskId], set: { forDay: input.forDay ?? null } });
    else await tx.delete(myDay).where(and(eq(myDay.userId, user.id), eq(myDay.taskId, taskId)));
    await notifyInbox(tx, user.id);
    return { pinned: input.on };
  });
}

/**
 * Briefing AF16: Reihenfolge des Tagesfokus – die Person ordnet frei (Ziehen oder „nach oben/unten“). Persönlich, ohne
 * Projekt-Ereignis; nur eigene Vormerkungen werden angefasst.
 */
export async function orderMyDay(user: SessionUser, input: { opId: string; taskIds: string[] }) {
  const { opId, ...request } = input;
  return runOperation<{ ok: true }>({ scope: 'instance', actorId: user.id, opId, kind: 'myday.order', request }, 200, async (tx) => {
    for (const [i, id] of input.taskIds.entries()) await tx.update(myDay).set({ rank: i }).where(and(eq(myDay.userId, user.id), eq(myDay.taskId, id)));
    await notifyInbox(tx, user.id);
    return { ok: true };
  });
}

/* ---------- 0.156 (ADR 0158): Bausteine von Mein Tag ---------- */

/** Projekte, in denen die Person Mitglied ist (nicht archiviert, keine Vorlage, Arbeitsgruppe nicht gesperrt) */
async function myProjects(userId: string) {
  return db
    .select({ id: project.id, name: project.name, workspaceId: project.workspaceId, role: projectMember.role, tools: sql<string[]>`coalesce(${project.settings}->'tools', '[]'::jsonb)` })
    .from(project)
    .innerJoin(projectMember, and(eq(projectMember.projectId, project.id), eq(projectMember.userId, userId)))
    .innerJoin(workspaceMember, and(eq(workspaceMember.workspaceId, project.workspaceId), eq(workspaceMember.userId, userId), eq(workspaceMember.suspended, false)))
    // ADR 0375: API access leaves out workspaces that switched it off
    .where(and(isNull(project.archivedAt), isNull(project.trashedAt), sql`coalesce((${project.settings}->>'template')::boolean, false) = false`, apiOpenWorkspace(project.workspaceId)));
}

export async function dayPrefs(userId: string): Promise<MyDayPrefs> {
  const [r] = await db.select({ prefs: userDayPrefs.prefs }).from(userDayPrefs).where(eq(userDayPrefs.userId, userId));
  return normalizeMyDayPrefs(r?.prefs);
}

/** Einstellungen speichern – kontobezogen, nie in Projekten oder Vorlagen; andere Geräte erfahren es über den Eingang */
export async function saveDayPrefs(user: SessionUser, input: { opId: string; prefs: MyDayPrefs }) {
  const prefs = normalizeMyDayPrefs(input.prefs);
  return runOperation<MyDayPrefs>({ scope: 'instance', actorId: user.id, opId: input.opId, kind: 'myday.prefs', request: input }, 200, async (tx) => {
    await tx.insert(userDayPrefs).values({ userId: user.id, prefs }).onConflictDoUpdate({ target: userDayPrefs.userId, set: { prefs, updatedAt: new Date() } });
    await notifyInbox(tx, user.id);
    return prefs;
  });
}

/**
 * Heute eingeplant, Wartet auf mich, Weiterarbeiten – jeweils über die Lesewege und Rechte der Projekte (Bereiche,
 * Gäste, Entwürfe). Termine nur, wo ich verantwortlich oder beteiligt bin (nicht abgesagt), Einsätze nur meine.
 * `today` und `tz` sind der Kalendertag und die Zeitzone des Geräts.
 */
export async function dayBlocks(user: SessionUser, today: string, tz: string): Promise<MyDayBlocksDto> {
  const projects = await myProjects(user.id);
  const prefs = await dayPrefs(user.id);
  if (!projects.length) return { prefs, projects: [], agenda: [], waiting: [], recent: [] };
  const byId = new Map(projects.map((p) => [p.id, p]));
  const ids = projects.map((p) => p.id);
  const cursors = new Map(
    (
      await db
        .select({ id: schema.event.scopeId, seq: sql<string>`max(${schema.event.seq})` })
        .from(schema.event)
        .where(and(eq(schema.event.scopeType, 'project'), inArray(schema.event.scopeId, ids)))
        .groupBy(schema.event.scopeId)
    ).map((r) => [r.id, Number(r.seq)]),
  );
  const accessCache = new Map<string, Access>();
  const accessOf = async (pid: string) => {
    if (!accessCache.has(pid)) accessCache.set(pid, await accessFor(db, pid, user.id, byId.get(pid)!.role));
    return accessCache.get(pid)!;
  };
  const { projectEvent, eventAttendee, projectShift, approval, decisionRequest } = schema;
  // R156-04: Zeitgebundenes als halboffenes Intervall [Beginn, Ende) mit dem Tag der Person [00:00, nächster Tag 00:00) schneiden
  const midnight = (day: string) => {
    const r = zonedToUtc(day, '00:00', tz);
    if (r.kind === 'ok') return r.at.getTime();
    if (r.kind === 'ambiguous') return r.earlier.getTime();
    const g = zonedToUtc(day, '01:00', tz); // Zeitumstellung um Mitternacht: der Tag beginnt mit der ersten gültigen Uhrzeit
    return g.kind === 'ok' ? g.at.getTime() : g.kind === 'ambiguous' ? g.earlier.getTime() : Date.parse(`${day}T00:00:00Z`);
  };
  const dayStart = midnight(today), dayEnd = midnight(addDays(today, 1));
  const cut = (startAt: Date, endAt: Date) => {
    const a = startAt.getTime(), b = endAt.getTime();
    const hits = b > a ? a < dayEnd && b > dayStart : a >= dayStart && a < dayEnd;
    if (!hits) return null;
    return { startTime: a < dayStart ? '00:00' : utcToZoned(startAt, tz).time, endTime: b > dayEnd ? null : b === dayEnd ? '24:00' : utcToZoned(endAt, tz).time };
  };

  // Heute eingeplant: Termine, die heute (Ortszeit der Person) stattfinden
  const evRows = await db
    .select({ id: projectEvent.id, projectId: projectEvent.projectId, areaId: projectEvent.areaId, title: projectEvent.title, allDay: projectEvent.allDay, startDay: projectEvent.startDay, endDay: projectEvent.endDay, startAt: projectEvent.startAt, endAt: projectEvent.endAt, location: projectEvent.location, onlineUrl: projectEvent.onlineUrl, responsibleIds: projectEvent.responsibleIds, role: eventAttendee.role, response: eventAttendee.response })
    .from(projectEvent)
    .leftJoin(eventAttendee, and(eq(eventAttendee.eventId, projectEvent.id), eq(eventAttendee.userId, user.id)))
    .where(
      and(
        inArray(projectEvent.projectId, ids),
        isNull(projectEvent.cancelledAt),
        isNotNull(projectEvent.startDay),
        lte(projectEvent.startDay, addDays(today, 1)),
        gte(sql`coalesce(${projectEvent.endDay}, ${projectEvent.startDay})`, addDays(today, -1)),
        or(sql`${user.id} = any(${projectEvent.responsibleIds})`, isNotNull(eventAttendee.userId)),
      ),
    );
  const agenda: MyDayAgendaItemDto[] = [];
  // Werkzeug aus oder für mich nicht sichtbar: keine Termine/Einsätze daraus (wie auf der Übersicht)
  const toolOn = async (pid: string, tool: 'events' | 'resources') => {
    const p = byId.get(pid)!;
    return p.tools.includes(tool) && toolVisible(tool, toolViewer(p.role, await accessOf(pid)));
  };
  for (const e of evRows) {
    if (!(await toolOn(e.projectId, 'events'))) continue;
    if (e.response === 'no' && !e.responsibleIds.includes(user.id)) continue;
    // Ganztägiges: Kalendertage einschließlich (eigene Semantik); Zeitgebundenes: halboffen
    let times: { startTime: string | null; endTime: string | null };
    if (e.allDay) {
      if (e.startDay! > today || (e.endDay ?? e.startDay!) < today) continue;
      times = { startTime: null, endTime: null };
    } else {
      const c = e.startAt ? cut(e.startAt, e.endAt ?? e.startAt) : null;
      if (!c) continue;
      times = c;
    }
    if (!ctxSees({ access: await accessOf(e.projectId) }, e.areaId)) continue;
    agenda.push({ kind: 'event', id: e.id, projectId: e.projectId, projectName: byId.get(e.projectId)!.name, title: e.title, allDay: e.allDay, ...times, location: e.location, onlineUrl: e.onlineUrl, role: e.role ?? (e.responsibleIds.includes(user.id) ? 'verantwortlich' : null) });
  }
  const shifts = await db
    .select({ id: projectShift.id, projectId: projectShift.projectId, title: projectShift.title, startAt: projectShift.startAt, endAt: projectShift.endAt, location: projectShift.location, state: projectShift.state, eventCancelled: projectEvent.cancelledAt })
    .from(projectShift)
    .leftJoin(projectEvent, eq(projectEvent.id, projectShift.eventId))
    .where(and(inArray(projectShift.projectId, ids), eq(projectShift.userId, user.id), ne(projectShift.state, 'declined'), lt(projectShift.startAt, new Date(Date.parse(`${addDays(today, 2)}T00:00:00Z`))), gt(projectShift.endAt, new Date(Date.parse(`${addDays(today, -1)}T00:00:00Z`)))));
  for (const s of shifts) {
    if (s.eventCancelled || !(await toolOn(s.projectId, 'resources'))) continue;
    const c = cut(s.startAt, s.endAt);
    if (!c) continue;
    agenda.push({ kind: 'shift', id: s.id, projectId: s.projectId, projectName: byId.get(s.projectId)!.name, title: s.title, allDay: false, ...c, location: s.location, role: null });
  }
  agenda.sort((x, y) => Number(!x.allDay) - Number(!y.allDay) || (x.startTime ?? '').localeCompare(y.startTime ?? '') || x.title.localeCompare(y.title, 'de'));

  // Wartet auf mich: eigene Abnahmen und Entscheidungen – nur Projekte mit Treffern, je Projekt mit seinen Rechten
  const waiting: MyDayWaitingDto[] = [];
  const apPids = (await db.selectDistinct({ pid: approval.projectId }).from(approval).where(and(inArray(approval.projectId, ids), eq(approval.state, 'pending'), eq(approval.approverId, user.id)))).map((r) => r.pid);
  const decPids = (await db.selectDistinct({ pid: decisionRequest.projectId }).from(decisionRequest).where(and(inArray(decisionRequest.projectId, ids), eq(decisionRequest.state, 'open'), eq(decisionRequest.responsibleId, user.id)))).map((r) => r.pid);
  for (const pid of apPids) {
    const r = await pendingApprovals(db, pid, await accessOf(pid), undefined, user.id);
    for (const a of r.items) waiting.push({ kind: 'approval', id: a.id, projectId: pid, projectName: byId.get(pid)!.name, title: a.title, target: { kind: a.kind, id: a.targetId, folderId: a.folderId }, due: null });
  }
  for (const pid of decPids)
    for (const d of await decisionsForMe(db, pid, user.id, await accessOf(pid))) waiting.push({ kind: 'decision', id: d.id, projectId: pid, projectName: byId.get(pid)!.name, title: d.question, target: null, due: d.dueDate });
  waiting.sort((x, y) => (x.due ?? '9999').localeCompare(y.due ?? '9999') || x.projectName.localeCompare(y.projectName, 'de'));

  // Weiterarbeiten: zuletzt geöffnete Inhalte (Prüfung je Zeile im Dienst), über alle Arbeitsgruppen
  const wss = [...new Set(projects.map((p) => p.workspaceId))];
  const recent = (await Promise.all(wss.map((w) => recentItems(user.id, w)))).flat().sort((a, b) => b.usedAt.localeCompare(a.usedAt)).slice(0, 6);
  // R156-06: Projekte mit Terminen/Einsätzen/Wartendem abonniert der Browser (auch ohne eigene Aufgaben) – ab dem Cursor,
  // der VOR dem Lesen festgehalten wurde: nichts zwischen Lesen und Abo geht verloren
  const live = [...new Set([...agenda, ...waiting].map((x) => x.projectId))];
  return { prefs, projects: live.map((id) => ({ id, cursor: cursors.get(id) ?? 0 })), agenda, waiting, recent };
}
