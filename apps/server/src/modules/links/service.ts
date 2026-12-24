import type { LinkMeaning } from './schema.js';
import { and, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { LinkKind, LinkedItemDto } from '@werft/contracts';
import { notFound, unprocessable } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { areaCondition, areaOf, ctxSees, seesIntake, seesTask, seesTool, taskCondition, toolAccess, toolOfKind, type Access, intakeCondition, seesData } from '../access/service.js';
import type { ProjectCtx } from '../tasks/service.js';
import { reference as approvalReference } from '../approvals/service.js';
import { excerptOf } from '../comments/service.js';
import { decisionTexts } from '../talk/service.js';
import { seesPeople } from '../people/service.js';
import { dropPairRoles, rolesFor } from './roles.js';

type Q = Tx | typeof db;
type Ref = { kind: LinkKind; id: string };
const { contentLink, fileLink, task, docPage, file, folder, talkTopic, intakeItem, projectEvent, decisionRequest, projectGoal, projectRisk } = schema;
const keyOf = (r: Ref) => `${r.kind}:${r.id}`;

/** Ein Paar in fester Reihenfolge – jede Verknüpfung gibt es nur einmal */
export function ordered(x: Ref, y: Ref): [Ref, Ref] {
  return keyOf(x) < keyOf(y) ? [x, y] : [y, x];
}

/** Gibt es den Inhalt in diesem Projekt und sieht die Person ihn? (sonst 404 – wie unbekannt) */
async function check(tx: Tx, ctx: ProjectCtx & { role?: string }, r: Ref) {
  const at = await areaOf(tx, r.kind, r.id);
  if (!at || at.projectId !== ctx.projectId) throw notFound();
  // ADR 0235: Inhalte verborgener Werkzeuge
  if (!seesTool(ctx.access, toolOfKind(r.kind) ?? '')) throw notFound();
  // ADR 0064: Vorgänge im Eingang nur für Leitung und Mitglieder mit „Bearbeiten“
  if (r.kind === 'intake' && !seesData(ctx.access, 'intake')) throw notFound();
  // ADR 0116: Budgetpositionen wie das Budget – Leitung und „Bearbeiten“
  if (r.kind === 'budget' && !seesData(ctx.access, 'budget')) throw notFound();
  // ADR 0117: Kontakte nur mit Personendaten-Recht, Einsätze nur für Planende
  if (r.kind === 'contact' && !(await seesPeople(tx, { ...ctx, role: ctx.role ?? 'guest' }))) throw notFound();
  if (r.kind === 'shift' && !seesData(ctx.access, 'resources')) throw notFound();
  // ADR 0113: „nur zugewiesene Vorgänge“
  if (r.kind === 'intake' && ctx.access?.intakeOwner) {
    const [it] = await tx.select({ assigneeId: intakeItem.assigneeId }).from(intakeItem).where(eq(intakeItem.id, r.id));
    if (it?.assigneeId !== ctx.access.intakeOwner) throw notFound();
  }
  // ADR 0084: Ziele und Risiken nie für Gäste
  if ((r.kind === 'goal' || r.kind === 'risk') && ctx.access?.guest) throw notFound();
  // ADR 0077: Entwürfe von Entscheidungsanfragen kennt nur, wer sie angelegt hat
  if (r.kind === 'decision') {
    const [d] = await tx.select({ state: decisionRequest.state, createdBy: decisionRequest.createdBy }).from(decisionRequest).where(eq(decisionRequest.id, r.id));
    if (!d || (d.state === 'draft' && d.createdBy !== ctx.actor.id)) throw notFound();
  }
  if (r.kind === 'approval') {
    if (!await approvalReference(tx, ctx.projectId, r.id, ctx.access)) throw notFound();
    return at;
  }
  if (r.kind === 'comment') {
    const [row] = await tx.select({ id: schema.comment.id }).from(schema.comment).innerJoin(task, eq(task.id, schema.comment.taskId)).where(and(eq(schema.comment.workspaceId, ctx.workspaceId), eq(schema.comment.id, r.id), isNull(schema.comment.deletedAt), isNull(task.archivedAt)));
    if (!row || !at.taskId || !seesTask(ctx.access, { id: at.taskId, areaId: at.areaId })) throw notFound();
    return at;
  }
  const visible = r.kind === 'task' ? seesTask(ctx.access, { id: r.id, areaId: at.areaId }) : ctxSees(ctx, at.areaId);
  if (!visible) throw notFound();
  return at;
}

/** ADR 0135: dieselbe Sicht- und Projektprüfung für Kontextrollen */
export const checkRef = check;

/**
 * Audit F10: zwei Inhalte verknüpfen oder lösen. Datei ↔ Aufgabe bleibt in der Ablage (`PUT /files/:id/links`).
 * Je Ende ein Ereignis mit dessen Bereich – wer eines der beiden nicht sieht, erfährt von dieser Seite nichts.
 */
export async function setLink(ctx: ProjectCtx & { role?: string }, input: { opId: string; from: Ref; to: Ref; on: boolean }) {
  const { opId, ...request } = input;
  if (keyOf(input.from) === keyOf(input.to)) throw unprocessable('Ein Inhalt kann nicht mit sich selbst verknüpft werden.');
  const kinds = new Set([input.from.kind, input.to.kind]);
  if (kinds.has('file') && kinds.has('task')) throw unprocessable('Dateien und Aufgaben verknüpfst du über die Ablage.');
  return runOperation<{ on: boolean }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'link.set', request: { projectId: ctx.projectId, ...request } }, 200, async (tx) => {
    const areas = [await check(tx, ctx, input.from), await check(tx, ctx, input.to)];
    const [a, b] = ordered(input.from, input.to);
    const where = and(eq(contentLink.projectId, ctx.projectId), eq(contentLink.aKind, a.kind), eq(contentLink.aId, a.id), eq(contentLink.bKind, b.kind), eq(contentLink.bId, b.id));
    if (input.on) {
      await tx
        .insert(contentLink)
        .values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, aKind: a.kind, aId: a.id, bKind: b.kind, bId: b.id, createdBy: ctx.actor.id })
        .onConflictDoNothing();
    } else {
      await tx.delete(contentLink).where(where);
      // ADR 0135: Beziehung Kontakt ↔ Anlass gelöst – ihre Rollen gehen mit
      if (input.from.kind === 'contact' || input.to.kind === 'contact') {
        const [c, o] = input.from.kind === 'contact' ? [input.from, input.to] : [input.to, input.from];
        await dropPairRoles(tx, ctx.projectId, c.id, o.id);
      }
    }
    const ends = [input.from, input.to];
    for (let i = 0; i < 2; i++) {
      const r = ends[i]!;
      await emitEvent(tx, {
        scope: { type: 'project', id: ctx.projectId },
        workspaceId: ctx.workspaceId,
        type: 'link.changed',
        actorId: ctx.actor.id,
        opId,
        entityId: r.id,
        payload: { kind: r.kind, id: r.id },
        area: areas[i]!.areaId,
        task: r.kind === 'task' ? r.id : (r.kind === 'comment' || r.kind === 'approval') ? areas[i]!.taskId : null,
      });
    }
    return { on: input.on };
  });
}

/**
 * Verknüpfung innerhalb einer anderen Operation anlegen (Audit 0.36 F09: Entscheidung ↔ Notiz/Datei). Sicht und
 * Projekt prüft die aufrufende Stelle; `areas` sind die Bereiche der beiden Enden (für die Ereignisse).
 */
export async function addLinkTx(tx: Tx, ctx: ProjectCtx, opId: string, from: Ref, to: Ref, areas: [string | null, string | null], fromIsOrigin = false, meaning: LinkMeaning | null = null) {
  const [a, b] = ordered(from, to);
  const origin = fromIsOrigin ? (keyOf(a) === keyOf(from) ? 'a' : 'b') : null;
  const inserted = await tx
    .insert(contentLink)
    .values({ workspaceId: ctx.workspaceId, projectId: ctx.projectId, aKind: a.kind, aId: a.id, bKind: b.kind, bId: b.id, origin, meaning: origin ? meaning : null, createdBy: ctx.actor.id })
    .onConflictDoNothing()
    .returning({ id: contentLink.aId });
  if (!inserted.length) return;
  const ends = [from, to];
  for (let i = 0; i < 2; i++) {
    const r = ends[i]!;
    await emitEvent(tx, { scope: { type: 'project', id: ctx.projectId }, workspaceId: ctx.workspaceId, type: 'link.changed', actorId: ctx.actor.id, opId, entityId: r.id, payload: { kind: r.kind, id: r.id }, area: areas[i]!, task: r.kind === 'task' ? r.id : (r.kind === 'comment' || r.kind === 'approval') ? (await areaOf(tx, r.kind, r.id))?.taskId : null });
  }
}

type Rel = { relation: 'origin' | 'derived' | 'feedback' | 'handles' | 'next' | 'nextOf' | 'prep' | 'prepFor' | 'cost' | 'costOf' | 'contact' | 'contactFor' | 'shift' | 'shiftFor' | 'material' | 'materialFor' | 'needs' | 'neededBy' | 'bound' | 'boundTo' | 'field' | 'fieldOf' | null; viaFeedback?: number | null; fixed?: boolean; fieldName?: string; fieldId?: string; explicit?: boolean };
type Other = Ref & Rel;

/**
 * Andere Enden der Verknüpfungen eines Inhalts – ausdrücklich (`content_link`, mit Anlass), Datei ↔ Aufgabe aus der
 * Ablage (Anlass: Rückmeldung) und Aufgaben aus Gesprächen (Thema oder Antwort, `task_id`).
 */
async function others(q: Q, projectId: string, r: Ref): Promise<Other[]> {
  const rows = await q
    .select({ aKind: contentLink.aKind, aId: contentLink.aId, bKind: contentLink.bKind, bId: contentLink.bId, origin: contentLink.origin, meaning: contentLink.meaning })
    .from(contentLink)
    .where(and(eq(contentLink.projectId, projectId), or(and(eq(contentLink.aKind, r.kind), eq(contentLink.aId, r.id)), and(eq(contentLink.bKind, r.kind), eq(contentLink.bId, r.id)))));
  const out: Other[] = rows.map((x) => {
    const selfIsA = x.aKind === r.kind && x.aId === r.id;
    const other = selfIsA ? { kind: x.bKind, id: x.bId } : { kind: x.aKind, id: x.aId };
    const selfIsOrigin = !!x.origin && (x.origin === 'a') === selfIsA;
    // ADR 0116: Kosten – an der Aufgabe „Budgetposition“, an der Position „Kosten zu“
    if (other.kind === 'budget') return { ...other, relation: 'cost' as const };
    if (r.kind === 'budget') return { ...other, relation: 'costOf' as const };
    // ADR 0117: Ansprechperson und Einsatz
    if (other.kind === 'contact') return { ...other, relation: 'contact' as const };
    if (r.kind === 'contact') return { ...other, relation: 'contactFor' as const };
    if (other.kind === 'shift') return { ...other, relation: 'shift' as const };
    if (r.kind === 'shift') return { ...other, relation: 'shiftFor' as const };
    // ADR 0121: Ordner als Material einer Aufgabe (direkt öffnend statt Texthinweis)
    if (other.kind === 'folder') return { ...other, relation: 'material' as const };
    if (r.kind === 'folder') return { ...other, relation: 'materialFor' as const };
    // ADR 0115: fachliche Beschriftung statt nur „Entstanden aus“ – vom Anlass aus „Nächster Schritt“/„Vorbereitung“
    const relation: Rel['relation'] = !x.origin
      ? null
      : x.meaning === 'next'
        ? selfIsOrigin
          ? 'next'
          : 'nextOf'
        : x.meaning === 'prep'
          ? selfIsOrigin
            ? 'prep'
            : 'prepFor'
          : selfIsOrigin
            ? 'derived'
            : 'origin';
    return { ...other, relation };
  }).map((o) => ({ ...o, explicit: true }));
  if (r.kind === 'task') {
    const files = await q
      .select({
        id: fileLink.fileId,
        via: sql<number | null>`(select min(c.version_number) from ${schema.fileComment} c where c.file_id = "file_link"."file_id" and c.task_id = ${r.id})`,
        // Gesamtabnahme: nur „Entstanden aus“, wenn die Aufgabe aus einer Rückmeldung angelegt wurde – sonst „Zugeordnet“
        created: sql<boolean>`exists (select 1 from ${schema.fileComment} c where c.file_id = "file_link"."file_id" and c.task_id = ${r.id} and not c.task_assigned)`,
      })
      .from(fileLink)
      .where(and(eq(fileLink.projectId, projectId), eq(fileLink.taskId, r.id)));
    out.push(...files.map((x) => ({ kind: 'file' as const, id: x.id, relation: x.via === null ? null : x.created ? ('origin' as const) : ('feedback' as const), viaFeedback: x.via })));
    const topics = await q
      .select({ id: talkTopic.id })
      .from(talkTopic)
      .where(and(eq(talkTopic.projectId, projectId), sql`(${talkTopic.taskId} = ${r.id} or exists (select 1 from ${schema.talkPost} p where p.topic_id = "talk_topic"."id" and p.task_id = ${r.id}) or exists (select 1 from ${schema.talkDecision} d where d.topic_id = "talk_topic"."id" and d.task_id = ${r.id}))`));
    out.push(...topics.map((x) => ({ kind: 'topic' as const, id: x.id, relation: 'origin' as const, fixed: true })));
  }
  // W1 (ADR 0167): echte Abhängigkeiten und Fristbindung aus ihren eigenen Tabellen – nur gelesen, hier nicht lösbar
  // (Pflege bleibt im Abhängigkeits-Editor bzw. an der Frist)
  if (r.kind === 'task') {
    const deps = await q
      .select({ taskId: schema.taskDependency.taskId, on: schema.taskDependency.dependsOnId })
      .from(schema.taskDependency)
      .where(and(eq(schema.taskDependency.projectId, projectId), or(eq(schema.taskDependency.taskId, r.id), eq(schema.taskDependency.dependsOnId, r.id))));
    for (const d of deps) out.push(d.taskId === r.id ? { kind: 'task' as const, id: d.on, relation: 'needs' as const, fixed: true } : { kind: 'task' as const, id: d.taskId, relation: 'neededBy' as const, fixed: true });
    const [b] = await q.select({ binding: task.eventBinding }).from(task).where(and(eq(task.projectId, projectId), eq(task.id, r.id)));
    if (b?.binding?.eventId) out.push({ kind: 'event' as const, id: b.binding.eventId, relation: 'boundTo' as const, fixed: true });
  }
  if (r.kind === 'event') {
    const bound = await q
      .select({ id: task.id })
      .from(task)
      .where(and(eq(task.projectId, projectId), sql`${task.eventBinding}->>'eventId' = ${r.id}`));
    out.push(...bound.map((x) => ({ kind: 'task' as const, id: x.id, relation: 'bound' as const, fixed: true })));
  }
  // ADR 0241: Terminfelder (ADR 0239) als Bezug – am Termin „<Feld> von“ die Aufgaben, an der Aufgabe der Termin;
  // gepflegt wird der Wert im Feld, hier nicht lösbar
  if (r.kind === 'event' || r.kind === 'task') {
    const evFields = await q.select({ id: schema.customField.id, name: schema.customField.name }).from(schema.customField).where(and(eq(schema.customField.projectId, projectId), eq(schema.customField.kind, 'event')));
    if (evFields.length && r.kind === 'event') {
      const rows = await q
        .select({ id: task.id, fields: task.fields })
        .from(task)
        .where(and(eq(task.projectId, projectId), or(...evFields.map((f) => sql`${task.fields}->>${f.id}::text = ${r.id}`))));
      for (const t of rows) for (const f of evFields) if (t.fields?.[f.id] === r.id) out.push({ kind: 'task' as const, id: t.id, relation: 'fieldOf' as const, fixed: true, fieldName: f.name, fieldId: f.id });
    }
    if (evFields.length && r.kind === 'task') {
      const [t] = await q.select({ fields: task.fields }).from(task).where(and(eq(task.projectId, projectId), eq(task.id, r.id)));
      for (const f of evFields) {
        const v = t?.fields?.[f.id];
        if (typeof v === 'string') out.push({ kind: 'event' as const, id: v, relation: 'field' as const, fixed: true, fieldName: f.name, fieldId: f.id });
      }
    }
  }
  if (r.kind === 'file') {
    const tasks = await q
      .select({
        id: fileLink.taskId,
        via: sql<boolean>`exists (select 1 from ${schema.fileComment} c where c.file_id = ${r.id} and c.task_id = "file_link"."task_id")`,
        created: sql<boolean>`exists (select 1 from ${schema.fileComment} c where c.file_id = ${r.id} and c.task_id = "file_link"."task_id" and not c.task_assigned)`,
      })
      .from(fileLink)
      .where(and(eq(fileLink.projectId, projectId), eq(fileLink.fileId, r.id)));
    out.push(...tasks.map((x) => ({ kind: 'task' as const, id: x.id, relation: !x.via ? null : x.created ? ('derived' as const) : ('handles' as const) })));
  }
  if (r.kind === 'topic') {
    const tasks = await q
      .select({ id: task.id })
      .from(task)
      .where(and(eq(task.projectId, projectId), sql`(${task.id} = (select t.task_id from ${talkTopic} t where t.id = ${r.id}) or ${task.id} in (select p.task_id from ${schema.talkPost} p where p.topic_id = ${r.id} and p.task_id is not null) or ${task.id} in (select d.task_id from ${schema.talkDecision} d where d.topic_id = ${r.id} and d.task_id is not null))`));
    out.push(...tasks.map((x) => ({ kind: 'task' as const, id: x.id, relation: 'derived' as const, fixed: true })));
  }
  // Doppelte Wege (z. B. ausdrücklich verknüpft und aus dem Gespräch entstanden): der genauere Anlass gewinnt
  const best = new Map<string, Other>();
  for (const o of out) {
    const k = keyOf(o);
    const cur = best.get(k);
    if (!cur) best.set(k, o);
    // ausdrücklich verknüpft bleibt lösbar; der genauere Anlass wird übernommen
    else if (!cur.relation && o.relation) best.set(k, { ...o, fixed: cur.fixed && o.fixed, explicit: cur.explicit || o.explicit });
  }
  return [...best.values()];
}

/**
 * Verknüpfte Inhalte – nur, was es noch gibt (nicht gelöscht, nicht im Papierkorb), was die Person sieht und was aus
 * einem zugeschalteten Werkzeug kommt. Sortiert nach Art, dann Titel.
 */
/** `people`: darf Personendaten sehen (`seesPeople`) – ohne werden Kontakte nie genannt */
export async function linkedItems(q: Q, projectId: string, r: Ref, access?: Access, people = false, refsOverride?: Other[]): Promise<LinkedItemDto[]> {
  const refs = refsOverride ?? await others(q, projectId, r);
  if (!refs.length) return [];
  const rel = new Map(refs.map((x) => [keyOf(x), x]));
  const [p] = await q.select({ settings: schema.project.settings }).from(schema.project).where(eq(schema.project.id, projectId));
  // ADR 0235: nur Werkzeuge, die die Person sieht
  const tools = (p?.settings?.tools ?? []).filter((x) => seesTool(access, x));
  const ids = (k: LinkKind) => [...new Set(refs.filter((x) => x.kind === k).map((x) => x.id))];
  const out: LinkedItemDto[] = [];
  const tIds = ids('task');
  if (tIds.length) {
    const rows = await q
      .select({ id: task.id, title: task.title, number: task.number, done: task.completedAt })
      .from(task)
      .where(and(eq(task.projectId, projectId), inArray(task.id, tIds), isNull(task.archivedAt), access ? taskCondition(access) : undefined));
    out.push(...rows.map((x) => ({ kind: 'task' as const, id: x.id, title: x.title, number: x.number, folderId: null, done: !!x.done })));
  }
  for (const id of ids('approval')) {
    const ref = await approvalReference(q, projectId, id, access);
    if (ref) out.push({ kind: 'approval', id, title: ref.row.title, number: null, folderId: null, done: false, approvalState: ref.row.state, version: ref.row.versionNumber });
  }
  const commentIds = ids('comment');
  if (commentIds.length) {
    const c = schema.comment;
    const rows = await q.select({ id: c.id, body: c.body, taskId: task.id, taskTitle: task.title, number: task.number }).from(c).innerJoin(task, eq(task.id, c.taskId)).where(and(eq(c.projectId, projectId), inArray(c.id, commentIds), isNull(c.deletedAt), isNull(task.archivedAt), access ? taskCondition(access) : undefined));
    out.push(...await Promise.all(rows.map(async x => ({ kind: 'comment' as const, id: x.id, title: await excerptOf(q, projectId, x.body), taskId: x.taskId, taskTitle: x.taskTitle, number: x.number, folderId: null, done: false }))));
  }
  const pIds = ids('page');
  if (pIds.length && tools.includes('docs')) {
    const rows = await q
      .select({ id: docPage.id, title: docPage.title })
      .from(docPage)
      .where(and(eq(docPage.projectId, projectId), inArray(docPage.id, pIds), isNull(docPage.archivedAt), access ? areaCondition(toolAccess(access, 'docs'), docPage.areaId) : undefined));
    out.push(...rows.map((x) => ({ kind: 'page' as const, id: x.id, title: x.title, number: null, folderId: null, done: false })));
  }
  const fIds = ids('file');
  if (fIds.length && tools.includes('files')) {
    const fileArea = sql`(select ${folder.areaId} from ${folder} where ${folder.id} = ${file.folderId})`;
    const rows = await q
      .select({
        id: file.id,
        title: file.name,
        folderId: file.folderId,
        version: sql<number | null>`(select v.number from ${schema.fileVersion} v where v.id = ${file.currentVersionId})`,
        approval: sql<{ state: 'pending' | 'approved' | 'changes'; versionNumber: number | null } | null>`(select json_build_object('state', a.state, 'versionNumber', a.version_number) from ${schema.approval} a where a.target_id = "file"."id" and a.target_kind = 'file' and a.state <> 'withdrawn' order by a.created_at desc limit 1)`,
      })
      .from(file)
      .where(and(eq(file.projectId, projectId), inArray(file.id, fIds), isNull(file.deletedAt), access ? areaCondition(toolAccess(access, 'files'), fileArea) : undefined));
    out.push(...rows.map((x) => ({ kind: 'file' as const, id: x.id, title: x.title, number: null, folderId: x.folderId, done: false, version: x.version, approval: x.approval })));
  }
  const journalIds = ids('journal');
  if (journalIds.length && tools.includes('journal')) {
    const j = schema.journalEntry;
    const rows = await q.select({ id: j.id, title: j.title }).from(j).where(and(eq(j.projectId, projectId), inArray(j.id, journalIds), isNull(j.archivedAt), access ? areaCondition(toolAccess(access, 'journal'), j.areaId) : undefined));
    out.push(...rows.map(x => ({ kind: 'journal' as const, ...x, number: null, folderId: null, done: false })));
  }
  const gIds = ids('topic');
  if (gIds.length && tools.includes('talk')) {
    const rows = await q
      .select({ id: talkTopic.id, title: talkTopic.title, done: talkTopic.resolvedAt })
      .from(talkTopic)
      .where(and(eq(talkTopic.projectId, projectId), inArray(talkTopic.id, gIds), isNull(talkTopic.deletedAt), access ? areaCondition(toolAccess(access, 'talk'), talkTopic.areaId) : undefined));
    const decided = await decisionTexts(
      q,
      rows.map((x) => x.id),
    );
    out.push(...rows.map((x) => ({ kind: 'topic' as const, id: x.id, title: x.title, number: null, folderId: null, done: !!x.done, decision: decided.get(x.id) ?? null })));
  }
  // ADR 0064: Vorgänge im Eingang (auch bei ausgeblendetem Werkzeug – Daten bleiben), nur für Berechtigte
  const iIds = ids('intake');
  if (iIds.length && access && seesData(access, 'intake')) {
    const rows = await q
      .select({ id: intakeItem.id, title: intakeItem.subject, state: intakeItem.state })
      .from(intakeItem)
      .where(and(eq(intakeItem.projectId, projectId), inArray(intakeItem.id, iIds), intakeCondition(access, intakeItem.areaId, intakeItem.assigneeId)));
    out.push(...rows.map((x) => ({ kind: 'intake' as const, id: x.id, title: x.title, number: null, folderId: null, done: x.state === 'closed' })));
  }
  // ADR 0072: Termine (auch bei ausgeblendetem Werkzeug – Daten bleiben); abgesagt = erledigt dargestellt
  const eIds = ids('event');
  if (eIds.length) {
    const rows = await q
      .select({ id: projectEvent.id, title: projectEvent.title, cancelled: projectEvent.cancelledAt, day: projectEvent.startDay })
      .from(projectEvent)
      .where(and(eq(projectEvent.projectId, projectId), inArray(projectEvent.id, eIds), access ? areaCondition(toolAccess(access, 'events'), projectEvent.areaId) : undefined));
    out.push(...rows.map((x) => ({ kind: 'event' as const, id: x.id, title: x.title, number: null, folderId: null, done: !!x.cancelled, day: x.day })));
  }
  // ADR 0077: Entscheidungsanfragen (Entwürfe nie – die sieht nur, wer sie angelegt hat); entschieden = erledigt
  const dIds = ids('decision');
  if (dIds.length) {
    const rows = await q
      .select({ id: decisionRequest.id, title: decisionRequest.question, state: decisionRequest.state })
      .from(decisionRequest)
      .where(and(eq(decisionRequest.projectId, projectId), inArray(decisionRequest.id, dIds), sql`${decisionRequest.state} <> 'draft'`, access ? areaCondition(access, decisionRequest.areaId) : undefined));
    out.push(...rows.map((x) => ({ kind: 'decision' as const, id: x.id, title: x.title, number: null, folderId: null, done: x.state === 'decided' || x.state === 'withdrawn' })));
  }
  // ADR 0084: Ziele und Risiken (nie für Gäste); erreicht/geschlossen = erledigt dargestellt
  const goalIds = ids('goal');
  if (goalIds.length && !access?.guest) {
    const rows = await q
      .select({ id: projectGoal.id, title: projectGoal.title, state: projectGoal.state })
      .from(projectGoal)
      .where(and(eq(projectGoal.projectId, projectId), inArray(projectGoal.id, goalIds), access ? areaCondition(toolAccess(access, 'goals'), projectGoal.areaId) : undefined));
    out.push(...rows.map((x) => ({ kind: 'goal' as const, id: x.id, title: x.title, number: null, folderId: null, done: x.state !== 'open' })));
  }
  // ADR 0116: Budgetpositionen nur für Budget-Berechtigte (wie das Budget selbst) und im sichtbaren Bereich
  const bIds = ids('budget');
  if (bIds.length && seesData(access, 'budget')) {
    const rows = await q
      .select({ id: schema.budgetLine.id, title: schema.budgetLine.title })
      .from(schema.budgetLine)
      .where(and(eq(schema.budgetLine.projectId, projectId), inArray(schema.budgetLine.id, bIds), access ? areaCondition(access, schema.budgetLine.areaId) : undefined));
    out.push(...rows.map((x) => ({ kind: 'budget' as const, id: x.id, title: x.title, number: null, folderId: null, done: false })));
  }
  // ADR 0117: Kontakte nur mit Personendaten-Recht (Name, keine Adressen), Einsätze nur für Planende
  const cIds = ids('contact');
  if (cIds.length && people && tools.includes('people')) {
    const rows = await q
      .select({ id: schema.projectContact.id, name: schema.projectContact.name })
      .from(schema.projectContact)
      .where(and(eq(schema.projectContact.projectId, projectId), inArray(schema.projectContact.id, cIds), access ? areaCondition(access, schema.projectContact.areaId) : undefined));
    out.push(...rows.map((x) => ({ kind: 'contact' as const, id: x.id, title: x.name, number: null, folderId: null, done: false })));
  }
  // ADR 0121: Ordner (Material) – nur mit Werkzeug „Ablage“ und im sichtbaren Bereich
  const folderIds = ids('folder');
  if (folderIds.length && tools.includes('files')) {
    const rows = await q
      .select({ id: folder.id, name: folder.name })
      .from(folder)
      .where(and(eq(folder.projectId, projectId), inArray(folder.id, folderIds), access ? areaCondition(toolAccess(access, 'files'), folder.areaId) : undefined));
    out.push(...rows.map((x) => ({ kind: 'folder' as const, id: x.id, title: x.name, number: null, folderId: x.id, done: false })));
  }
  const sIds = ids('shift');
  if (sIds.length && seesData(access, 'resources') && tools.includes('resources')) {
    const rows = await q
      .select({ id: schema.projectShift.id, title: schema.projectShift.title, state: schema.projectShift.state, startAt: schema.projectShift.startAt, endAt: schema.projectShift.endAt, zone: schema.projectShift.timeZone })
      .from(schema.projectShift)
      .where(and(eq(schema.projectShift.projectId, projectId), inArray(schema.projectShift.id, sIds), access ? areaCondition(access, schema.projectShift.areaId) : undefined));
    out.push(...rows.map((x) => ({ kind: 'shift' as const, id: x.id, title: x.title, number: null, folderId: null, day: x.startAt.toLocaleDateString('sv-SE', { timeZone: x.zone }), done: x.state === 'cancelled' || x.endAt.getTime() < Date.now() })));
  }
  const rIds = ids('risk');
  if (rIds.length && !access?.guest) {
    const rows = await q
      .select({ id: projectRisk.id, title: projectRisk.title, state: projectRisk.state })
      .from(projectRisk)
      .where(and(eq(projectRisk.projectId, projectId), inArray(projectRisk.id, rIds), access ? areaCondition(toolAccess(access, 'goals'), projectRisk.areaId) : undefined));
    out.push(...rows.map((x) => ({ kind: 'risk' as const, id: x.id, title: x.title, number: null, folderId: null, done: x.state === 'closed' })));
  }
  // ADR 0135: Kontextrollen nur mit Personendaten-Recht – an den sichtbaren Enden
  if (people && !refsOverride) {
    const ends = r.kind === 'contact' ? out.map((x) => x.id) : out.filter((x) => x.kind === 'contact').map((x) => x.id);
    const roles = await rolesFor(q, projectId, r, ends);
    for (const x of out) {
      const rs = (r.kind === 'contact' || x.kind === 'contact') && roles.get(x.id);
      if (rs && rs.length) x.roles = rs;
    }
  }
  // W11: Beziehung benennen; eine Datei mit offener Abnahme ist „Zur Prüfung“, wenn kein genauerer Anlass besteht
  for (const x of out) {
    const o = rel.get(keyOf(x));
    x.relation = o?.relation ?? (x.approval?.state === 'pending' ? 'review' : null);
    if (o?.viaFeedback) x.viaFeedback = o.viaFeedback;
    if (o?.fixed) x.fixed = true;
    if (o?.fieldName) x.fieldName = o.fieldName;
    // ADR 0243: Bezug aus einem Terminfeld – lösen leert das Feld (und eine zusätzliche ausdrückliche Verknüpfung)
    if (o?.fieldId) {
      x.fieldId = o.fieldId;
      x.fixed = true;
      if (o.explicit) x.linked = true;
    }
  }
  // ADR 0241: am Termin zu jeder Aufgabe aus einem Terminfeld die Personen ihrer Personenfelder (z. B. „Host“)
  if (r.kind === 'event') await addPersonFields(q, projectId, out.filter((x) => x.kind === 'task' && x.relation === 'fieldOf'), access);
  const order: LinkKind[] = ['intake', 'goal', 'risk', 'decision', 'event', 'task', 'page', 'file', 'topic'];
  return out.sort((x, y) => order.indexOf(x.kind) - order.indexOf(y.kind) || x.title.localeCompare(y.title, 'de'));
}

/** Kompakte Journalverweise gesammelt auflösen; aufrufende Stelle hat alle Journal-IDs bereits sichtgeprüft.
 * Dieselben Zielfilter wie bei einzelnen Verweisen, keine Abfrage je Journalkarte. */
export async function journalLinks(q: Q, ctx: ProjectCtx, journalIds: string[], people: boolean) {
  const result = new Map<string, LinkedItemDto[]>();
  if (!journalIds.length) return result;
  const rows = await q.select().from(contentLink).where(and(eq(contentLink.workspaceId, ctx.workspaceId), eq(contentLink.projectId, ctx.projectId),
    or(and(eq(contentLink.aKind, 'journal'), inArray(contentLink.aId, journalIds)), and(eq(contentLink.bKind, 'journal'), inArray(contentLink.bId, journalIds)))));
  const ends = new Map<string, Other[]>();
  for (const row of rows) {
    for (const [kind, id, otherKind, otherId, otherSide] of [[row.aKind, row.aId, row.bKind, row.bId, 'b'], [row.bKind, row.bId, row.aKind, row.aId, 'a']] as const) {
      // ADR 0216: Herkunft je Eintrag – das andere Ende war der Anlass („Entstanden aus“) bzw. entstand aus dem Eintrag
      const relation = !row.origin ? null : row.origin === otherSide ? 'origin' as const : 'derived' as const;
      if (kind === 'journal' && journalIds.includes(id)) ends.set(id, [...ends.get(id) ?? [], { kind: otherKind, id: otherId, relation }]);
    }
  }
  const refs = [...new Map([...ends.values()].flat().map(r => [keyOf(r), { ...r, relation: null }])).values()];
  const visible = new Map((await linkedItems(q, ctx.projectId, { kind: 'journal', id: journalIds[0]! }, ctx.access, people, refs)).map(x => [keyOf(x), x]));
  for (const [id, refs] of ends) result.set(id, refs.map(r => { const x = visible.get(keyOf(r)); return x ? ({ ...x, relation: r.relation ?? x.relation ?? null } as LinkedItemDto) : null; }).filter((x): x is LinkedItemDto => !!x));
  return result;
}

/**
 * ADR 0241: Personenfelder der Aufgaben als „Name: Personen“ – Mitglieder mit Namen, Personen ohne Konto nur mit
 * freigegebenem Werkzeug Personen (ADR 0237/0238), sonst neutral.
 */
async function addPersonFields(q: Q, projectId: string, items: LinkedItemDto[], access?: Access) {
  if (!items.length) return;
  const fields = await q.select({ id: schema.customField.id, name: schema.customField.name }).from(schema.customField).where(and(eq(schema.customField.projectId, projectId), eq(schema.customField.kind, 'person'))).orderBy(schema.customField.position);
  if (!fields.length) return;
  const rows = await q.select({ id: task.id, fields: task.fields }).from(task).where(inArray(task.id, items.map((x) => x.id)));
  const values = new Map(rows.map((r) => [r.id, r.fields ?? {}]));
  const ids = new Set<string>();
  for (const v of values.values()) for (const f of fields) for (const id of [v[f.id]].flat()) if (typeof id === 'string') ids.add(id);
  if (!ids.size) return;
  const names = new Map<string, string>();
  for (const u of await q.select({ id: schema.user.id, name: schema.user.name }).from(schema.user).where(inArray(schema.user.id, [...ids]))) names.set(u.id, u.name);
  if (seesTool(access, 'people')) {
    const c = schema.projectContact;
    for (const x of await q.select({ id: c.id, name: c.name, areaId: c.areaId }).from(c).where(and(eq(c.projectId, projectId), inArray(c.id, [...ids])))) if (ctxSees({ access }, x.areaId)) names.set(x.id, x.name);
  }
  for (const it of items) {
    const v = values.get(it.id);
    if (!v) continue;
    const lines = fields.flatMap((f) => {
      const list = [v[f.id]].flat().filter((id): id is string => typeof id === 'string');
      return list.length ? [{ name: f.name, value: list.map((id) => names.get(id) ?? '…').join(', ') }] : [];
    });
    if (lines.length) it.fieldValues = lines;
  }
}
