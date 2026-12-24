import { addDays } from '@werft/domain';
import type { ProjectRole } from '@werft/domain';
import type { NextStepDto } from '@werft/contracts';
import { and, asc, desc, eq, isNull, ne, sql } from 'drizzle-orm';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { areaCondition, stageOf, taskCondition, type Access, seesTool } from '../access/service.js';
import { scopeCondition, type AreaScope } from '../areas/service.js';
import { pending as pendingApprovals } from '../approvals/service.js';
import { waitingFor as decisionsForMe } from '../decisions/service.js';
import { urgentCondition } from '../tasks/repository.js';

/**
 * Projektinsel W12: wenige begründete nächste Schritte aus vorhandenen Daten (Abnahmen, Rückmeldungen,
 * Abhängigkeiten, Zuständigkeit, Entscheidungen, Termine). Nur Lesen – nichts wird automatisch geändert („kann
 * beginnen“ ≠ „hat begonnen“). Alles mit denselben Sichtbedingungen wie die übrigen Lesewege; Bereichsfilter wie die
 * Übersicht. Wer nicht handeln darf, bekommt keine Bearbeitungsaufforderung.
 */
type Q = Tx | typeof db;
const { task, taskAssignee, taskDependency, taskStatus, file, fileVersion, fileComment, fileSeen, folder, approval, talkTopic, talkDecision, talkResult, talkPost, contentLink, project } = schema;
const fileArea = sql`(select ${folder.areaId} from ${folder} where ${folder.id} = ${file.folderId})`;

export interface StepsCtx {
  projectId: string;
  actor: { id: string };
  role: ProjectRole;
  access: Access;
}

/** Darf die Person Inhalte bearbeiten (Mitglieder, Leitung, Gäste mit „Bearbeiten“)? */
export const canEdit = (ctx: Pick<StepsCtx, 'role' | 'access'>) => stageOf(ctx.access) === 'edit';

export async function nextSteps(q: Q, ctx: StepsCtx, today: string, scope?: AreaScope): Promise<NextStepDto[]> {
  const me = ctx.actor.id;
  const edit = canEdit(ctx);
  const [p] = await q.select({ settings: project.settings }).from(project).where(eq(project.id, ctx.projectId));
  // ADR 0235: nur Werkzeuge, die die Person sieht
  const tools = (p?.settings?.tools ?? []).filter((x) => seesTool(ctx.access, x));
  const out: NextStepDto[] = [];
  const liveTask = and(eq(task.projectId, ctx.projectId), isNull(task.archivedAt), isNull(task.completedAt), isNull(task.parentId), taskCondition(ctx.access), scopeCondition(scope, task.areaId));
  const liveFile = and(eq(file.projectId, ctx.projectId), isNull(file.deletedAt), areaCondition(ctx.access, fileArea), scopeCondition(scope, fileArea));

  // 1 · Abnahmen, die auf mich warten (eigene ausstehende Handlung)
  const mine = await pendingApprovals(q, ctx.projectId, ctx.access, scope, me);
  for (const a of mine.items) out.push({ key: `approval:${a.id}`, kind: 'approval', rank: 0, target: { kind: a.kind, id: a.targetId, title: a.title, folderId: a.folderId }, canAct: true });
  // 1b · ADR 0077: Fragen, die ich entscheiden soll
  const inScope = (areaId: string | null) => scope === undefined || (scope === null ? areaId === null : !!areaId && scope.includes(areaId));
  for (const d of await decisionsForMe(q, ctx.projectId, me, ctx.access))
    if (inScope(d.areaId)) out.push({ key: `decide:${d.id}`, kind: 'decide', rank: 0, target: { kind: 'decision', id: d.id, title: d.question, folderId: null }, due: d.dueDate, canAct: true });

  if (tools.includes('files')) {
    // 2 · Zu meiner Fassung sind fremde Rückmeldungen offen
    const own = await q
      .select({ id: file.id, name: file.name, folderId: file.folderId, n: sql<number>`count(${fileComment.id})::int` })
      .from(file)
      .innerJoin(fileVersion, eq(fileVersion.id, file.currentVersionId))
      .innerJoin(fileComment, and(eq(fileComment.fileId, file.id), isNull(fileComment.parentId), isNull(fileComment.deletedAt), eq(fileComment.state, 'open'), ne(fileComment.authorId, me)))
      .where(and(liveFile, eq(fileVersion.uploaderId, me)))
      .groupBy(file.id)
      .orderBy(desc(sql`max(${fileComment.createdAt})`))
      .limit(3);
    for (const f of own) out.push({ key: `feedback:${f.id}:${f.n}`, kind: 'feedback', rank: 0, target: { kind: 'file', id: f.id, title: f.name, folderId: f.folderId }, n: f.n, canAct: true });
    // 3 · Auf meine offene Rückmeldung kam seit meinem letzten Öffnen eine Antwort
    const replies = await q
      .select({ id: file.id, name: file.name, folderId: file.folderId, last: sql<string>`max(r.created_at)::text` })
      .from(file)
      .innerJoin(fileComment, and(eq(fileComment.fileId, file.id), isNull(fileComment.parentId), isNull(fileComment.deletedAt), eq(fileComment.state, 'open'), eq(fileComment.authorId, me)))
      .innerJoin(sql`${fileComment} r`, sql`r.parent_id = ${fileComment.id} and r.deleted_at is null and r.author_id is distinct from ${me}`)
      .leftJoin(fileSeen, and(eq(fileSeen.fileId, file.id), eq(fileSeen.userId, me)))
      .where(and(liveFile, sql`(${fileSeen.seenAt} is null or r.created_at > ${fileSeen.seenAt})`))
      .groupBy(file.id)
      .limit(3);
    for (const f of replies) out.push({ key: `reply:${f.id}:${f.last}`, kind: 'reply', rank: 0, target: { kind: 'file', id: f.id, title: f.name, folderId: f.folderId }, canAct: true });
    // 4 · Neue Fassung seit der letzten Abnahme(-anfrage) – für Anfragende und Leitung
    const latest = q
      .selectDistinctOn([approval.targetId], { targetId: approval.targetId, versionNumber: approval.versionNumber, state: approval.state, requestedBy: approval.requestedBy, id: approval.id })
      .from(approval)
      .where(and(eq(approval.projectId, ctx.projectId), eq(approval.targetKind, 'file'), ne(approval.state, 'withdrawn')))
      .orderBy(approval.targetId, desc(approval.createdAt))
      .as('latest');
    const moved = await q
      .select({ id: file.id, name: file.name, folderId: file.folderId, current: fileVersion.number, version: latest.versionNumber, requestedBy: latest.requestedBy, approvalId: latest.id })
      .from(file)
      .innerJoin(fileVersion, eq(fileVersion.id, file.currentVersionId))
      .innerJoin(latest, eq(latest.targetId, file.id))
      .where(and(liveFile, sql`${latest.versionNumber} < ${fileVersion.number}`))
      .limit(5);
    for (const f of moved) {
      if (f.requestedBy !== me && ctx.role !== 'lead') continue;
      out.push({ key: `version:${f.approvalId}:${f.current}`, kind: 'version', rank: 1, target: { kind: 'file', id: f.id, title: f.name, folderId: f.folderId }, version: f.version, current: f.current, canAct: edit });
    }
  }

  // 5 · Alle Vorgänger erledigt: kann beginnen (noch nicht begonnen; mir zugewiesen oder ohne Zuständige)
  const ready = await q
    .select({ id: task.id, title: task.title })
    .from(task)
    .innerJoin(taskStatus, eq(taskStatus.id, task.statusId))
    .where(
      and(
        liveTask,
        eq(taskStatus.category, 'open'),
        sql`exists (select 1 from ${taskDependency} d where d.task_id = "task"."id")`,
        sql`not exists (select 1 from ${taskDependency} d join ${task} b on b.id = d.depends_on_id where d.task_id = "task"."id" and b.completed_at is null and b.archived_at is null)`,
        edit
          ? sql`(exists (select 1 from ${taskAssignee} a where a.task_id = "task"."id" and a.user_id = ${me}) or not exists (select 1 from ${taskAssignee} a where a.task_id = "task"."id"))`
          : sql`exists (select 1 from ${taskAssignee} a where a.task_id = "task"."id" and a.user_id = ${me})`,
      ),
    )
    .orderBy(sql`${task.dueDate} asc nulls last`, asc(task.position))
    .limit(3);
  for (const t of ready) out.push({ key: `ready:${t.id}`, kind: 'ready', rank: 1, target: { kind: 'task', id: t.id, title: t.title, folderId: null }, canAct: edit });

  // 6 · Dringend und ohne Zuständige – nur, wer zuweisen darf
  if (edit) {
    const soon = addDays(today, 3);
    const lonely = await q
      .select({ id: task.id, title: task.title, due: task.dueDate })
      .from(task)
      .where(and(liveTask, urgentCondition(soon), sql`not exists (select 1 from ${taskAssignee} a where a.task_id = "task"."id")`))
      .orderBy(sql`${task.dueDate} asc nulls last`, asc(task.priority), asc(task.position))
      .limit(3);
    for (const t of lonely) out.push({ key: `unassigned:${t.id}`, kind: 'unassigned', rank: 1, target: { kind: 'task', id: t.id, title: t.title, folderId: null }, due: t.due, canAct: true });
  }

  // 7 · Ergebnis/Entscheidung ohne verknüpfte Umsetzung – nur Mitglieder (Vorschlag, kein Zwang)
  if (tools.includes('talk') && ctx.role !== 'guest') {
    const topics = await q
      .select({ id: talkTopic.id, title: talkTopic.title })
      .from(talkTopic)
      .where(
        and(
          eq(talkTopic.projectId, ctx.projectId),
          isNull(talkTopic.deletedAt),
          areaCondition(ctx.access, talkTopic.areaId),
          scopeCondition(scope, talkTopic.areaId),
          isNull(talkTopic.taskId),
          sql`(exists (select 1 from ${talkDecision} d where d.topic_id = "talk_topic"."id") or (select not r.cleared from ${talkResult} r where r.topic_id = "talk_topic"."id" order by r.set_at desc limit 1))`,
          sql`not exists (select 1 from ${talkDecision} d where d.topic_id = "talk_topic"."id" and d.task_id is not null)`,
          sql`not exists (select 1 from ${talkPost} pp where pp.topic_id = "talk_topic"."id" and pp.task_id is not null)`,
          sql`not exists (select 1 from ${contentLink} l where l.project_id = ${ctx.projectId} and ((l.a_kind = 'topic' and l.a_id = "talk_topic"."id" and l.b_kind = 'task') or (l.b_kind = 'topic' and l.b_id = "talk_topic"."id" and l.a_kind = 'task')))`,
        ),
      )
      .orderBy(desc(talkTopic.lastActivityAt))
      .limit(3);
    for (const t of topics) out.push({ key: `decision:${t.id}`, kind: 'decision', rank: 2, target: { kind: 'topic', id: t.id, title: t.title, folderId: null }, canAct: edit });
  }

  // 8 · Meine Aufgaben, die bis morgen fällig (oder überfällig) sind
  const due = await q
    .select({ id: task.id, title: task.title, due: task.dueDate })
    .from(task)
    .where(and(liveTask, sql`${task.dueDate} <= ${addDays(today, 1)}`, sql`exists (select 1 from ${taskAssignee} a where a.task_id = "task"."id" and a.user_id = ${me})`))
    .orderBy(asc(task.dueDate), asc(task.position))
    .limit(3);
  for (const t of due) out.push({ key: `due:${t.id}:${t.due}`, kind: 'due', rank: 2, target: { kind: 'task', id: t.id, title: t.title, folderId: null }, due: t.due, canAct: true });

  // Abnahme 0.58 F03: ein Inhalt nur einmal – die wichtigste Aussage führt, weitere Anlässe werden an derselben Zeile
  // genannt („heute fällig · noch niemand zuständig“) statt als eigene, gleich große Handlungsaufforderung
  const byTarget = new Map<string, NextStepDto>();
  for (const s of out.sort((a, b) => a.rank - b.rank)) {
    const k = `${s.target.kind}:${s.target.id}`;
    const lead = byTarget.get(k);
    if (!lead) {
      byTarget.set(k, { ...s });
      continue;
    }
    if (lead.kind !== s.kind && !lead.also?.includes(s.kind)) lead.also = [...(lead.also ?? []), s.kind];
    lead.due ??= s.due;
    lead.n ??= s.n;
    if (lead.version == null && s.version != null) (lead.version = s.version), (lead.current = s.current);
    // Zuständigkeit vergeben darf, wer den Anlass „ohne Zuständige“ bekommt
    if (s.kind === 'unassigned') lead.canAct = lead.canAct || s.canAct;
    lead.key = `${lead.key}+${s.key}`;
  }
  const merged = [...byTarget.values()];
  // Termin auch an anderen Anlässen zeigen, wenn er drängt (bis drei Tage)
  const taskIds = merged.filter((s) => s.target.kind === 'task' && !s.due).map((s) => s.target.id);
  if (taskIds.length) {
    const dues = await q
      .select({ id: task.id, due: task.dueDate })
      .from(task)
      .where(and(eq(task.projectId, ctx.projectId), sql`${task.id} in (${sql.join(taskIds.map((x) => sql`${x}::uuid`), sql`, `)})`, sql`${task.dueDate} <= ${addDays(today, 3)}`));
    for (const d of dues) {
      const s = merged.find((x) => x.target.kind === 'task' && x.target.id === d.id);
      if (s) s.due = d.due;
    }
  }
  return merged;
}
