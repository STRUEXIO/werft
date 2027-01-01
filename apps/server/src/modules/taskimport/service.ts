/*
 * 0.63 “Several tasks at once” (ADR 0057): Insert into the task field with query and dialogue “Import tasks
 * ...”. one Operation: create missing statuses and labels, then each task over `insertTask` (same rules as by
 * hand: members, access area, notification, event), checklists for them `matchImportTargets` (@werft/domain) –
 * same invoice as in the preview.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { ImportTasksInput, ImportTasksResult, TaskDto } from '@werft/contracts';
import { matchImportTargets, type DescriptionNode } from '@werft/domain';
import { unprocessable } from '../../app/errors.js';
import { schema, type Tx } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { resolveMatches } from './matches.js';
import { membership } from '../projects/repository.js';
import * as taskRepo from '../tasks/repository.js';
import { addDependenciesTx, emitTask, archiveRow, insertStatus, prepareTaskImport, updateTaskTx, reload, type ProjectCtx } from '../tasks/service.js';
import { insertLabel } from '../labels/service.js';
import { insertItems } from '../checklists/service.js';

export async function importTasks(ctx: ProjectCtx & { role: string }, input: ImportTasksInput) {
  const { opId, ...request } = input;
  return runOperation<ImportTasksResult>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.import', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    const { tasks, existing } = await resolveMatches(tx, ctx, input);
    if (!tasks.length) return { items: [], statuses: 0, labels: 0, skipped: 0, held: 0 };
    const { idByKey, ...result } = await importPlanTx(tx, ctx, opId, { ...input, plan: { ...input.plan, tasks } }, existing);
    if (ctx.role !== 'guest' && (input.source === 'jira' || input.source === 'asana')) {
      const records = tasks.flatMap(t => t.externalId && !t.match
        ? [{ taskId: idByKey.get(t.key)!, source: input.source, externalId: t.externalId }] : []);
      if (records.length) await tx.insert(schema.taskImportRecord).values(records);
    }
    return result;
  });
}

type PlanTask = ImportTasksInput['plan']['tasks'][number] & { descriptionDoc?: DescriptionNode | null };
/** Import plan without request fields; KaBa packages (ADR 0273) add rich descriptions and are not bound to BULK_MAX. */
export type ImportPlanInput = Omit<ImportTasksInput, 'opId' | 'source' | 'plan'> & { plan: Omit<ImportTasksInput['plan'], 'tasks'> & { tasks: PlanTask[] }; source?: ImportTasksInput['source'] };

/** The import itself inside a running operation – same rules as creating tasks by hand. `idByKey`: plan key → task. */
export async function importPlanTx(tx: Tx, ctx: ProjectCtx & { role: string }, opId: string, input: ImportPlanInput, existing = new Map<string, string>()): Promise<ImportTasksResult & { idByKey: Map<string, string> }> {
  {
    const { plan } = input;
    const keys = (xs: { key: string }[]) => new Set(xs.map((x) => x.key));
    const cols = keys(plan.columns);
    const labelKeys = keys(plan.labels);
    const memberKeys = keys(plan.members);
    if (keys(plan.tasks).size !== plan.tasks.length || cols.size !== plan.columns.length || labelKeys.size !== plan.labels.length) throw unprocessable('Doppelte Schlüssel im Import.');
    const byKey = new Map(plan.tasks.map(t => [t.key, t]));
    for (const t of plan.tasks) {
      if (t.parentKey && (!byKey.has(t.parentKey) || byKey.get(t.parentKey)?.parentKey))
        throw unprocessable('Ungültige übergeordnete Aufgabe im Import.');
      if (t.dependsOn?.some(key => (!byKey.has(key) && !existing.has(key)) || key === t.key))
        throw unprocessable('Ungültige Abhängigkeit im Import.');
      if (!cols.has(t.columnKey) || t.labelKeys.some((k) => !labelKeys.has(k)) || t.memberKeys.some((k) => !memberKeys.has(k)))
        throw unprocessable(`„${t.title}“ verweist auf eine unbekannte Spalte, ein unbekanntes Label oder eine unbekannte Person.`);
    }

    const list = input.listId ? await taskRepo.getList(tx, ctx.projectId, input.listId) : await taskRepo.defaultList(tx, ctx.projectId);
    if (!list) throw unprocessable('Diese Liste gibt es nicht.');
    const statuses = await taskRepo.statusesForList(tx, ctx.projectId, list.id);
    const labels = await tx.select({ id: schema.label.id, name: schema.label.name }).from(schema.label).where(eq(schema.label.projectId, ctx.projectId));
    if (input.statusId && !statuses.some((s) => s.id === input.statusId)) throw unprocessable('Diesen Status gibt es in diesem Projekt nicht.', { statusId: ['unbekannt'] });
    const guest = ctx.role === 'guest';
    const targets = matchImportTargets(plan, { statuses, labels }, { statusId: input.statusId ?? null, useSourceColumns: input.useSourceColumns && !guest });

    // Guests do not create statuses and labels (ADR 0018) – such information is omitted and counted
    let skipped = 0;
    const newStatus = new Map<string, string>();
    if (!guest) {
      for (const s of targets.newStatuses) {
        const last = (await taskRepo.statusesForList(tx, ctx.projectId, list.id)).at(-1);
        // Completed status at the end, all others before the first Completed status
        const dto = await insertStatus(tx, ctx, opId, { name: s.name, listId: list.ownWorkflow ? list.id : null, category: s.category === 'done' && (await taskRepo.statusesForList(tx, ctx.projectId, list.id)).some(x => x.category === 'done') ? 'active' : s.category, ...(s.category === 'done' && last ? { afterId: last.id } : {}) });
        newStatus.set(s.name.toLowerCase(), dto.id);
      }
    }
    const newLabel = new Map<string, string>();
    if (!guest) {
      for (const l of targets.newLabels) newLabel.set(l.name.toLowerCase(), (await insertLabel(tx, ctx, opId, l)).id);
    }
    const all = guest ? statuses : await taskRepo.statusesForList(tx, ctx.projectId, list.id);
    const firstOpen = all.find((s) => s.category !== 'done') ?? all[0]!;
    const fallback = input.statusId ?? firstOpen.id;
    const statusOf = (key: string): string => {
      const t = targets.statusFor[key];
      let id = !t ? fallback : 'id' in t ? t.id : (newStatus.get(t.newName.toLowerCase()) ?? fallback);
      return id;
    };
    const labelOf = (key: string): string | null => {
      const t = targets.labelFor[key];
      if (!t) return null;
      return 'id' in t ? t.id : (newLabel.get(t.newName.toLowerCase()) ?? null);
    };

    // Persons: only project members (guests not) – name otherwise in the description
    const people = new Map<string, string>();
    for (const [key, userId] of Object.entries(input.memberMap)) {
      if (!userId || !memberKeys.has(key)) continue;
      const m = await membership(tx, ctx.projectId, userId);
      if (m && m.role !== 'guest') people.set(key, userId);
    }
    const nameOf = new Map(plan.members.map((m) => [m.key, m.name]));

    const items: TaskDto[] = [];
    const idByKey = new Map(existing);
    const held = { n: 0 };
    const { insert, tryPasteTitles } = await prepareTaskImport(tx, ctx, opId, input.listId, held);
    if (!plan.tasks.some(t => t.parentKey || t.dependsOn?.length) && input.source === 'paste' && !guest && !input.sectionId && plan.tasks.length > 1) {
      const statusId = statusOf(plan.tasks[0]!.columnKey);
      const plain = plan.tasks.every(t => statusOf(t.columnKey) === statusId && !t.description && !t.descriptionDoc &&
        !t.completed && !t.checklist.length && !t.labelKeys.length && !t.memberKeys.length &&
        !t.dueDate && !t.startDate && t.priority == null);
      if (plain) {
        const batch = await tryPasteTitles(plan.tasks.map(t => t.title), statusId);
        if (batch) {
          plan.tasks.forEach((t, i) => idByKey.set(t.key, batch[i]!.id));
          return { items: batch, statuses: newStatus.size, labels: newLabel.size, skipped, held: held.n, idByKey };
        }
      }
    }
    const ordered = [...plan.tasks.filter(t => !t.parentKey), ...plan.tasks.filter(t => t.parentKey)];
    for (const t of ordered) {
      const labelIds = [...new Set(t.labelKeys.map(labelOf).filter((x): x is string => !!x))];
      if (guest) skipped += t.labelKeys.length - labelIds.length;
      const assigneeIds = [...new Set(t.memberKeys.map((k) => people.get(k)).filter((x): x is string => !!x))];
      const unmapped = t.memberKeys.filter((k) => !people.has(k)).map((k) => nameOf.get(k) ?? k);
      const description = [t.description.trim(), unmapped.length ? `Zuständig laut Import: ${unmapped.join(', ')}` : ''].filter(Boolean).join('\n\n');
      const note = unmapped.length ? `Zuständig laut Import: ${unmapped.join(', ')}` : '';
      const descriptionDoc = t.descriptionDoc
        ? { ...t.descriptionDoc, content: [...(t.descriptionDoc.content ?? []), ...(note ? [{ type: 'paragraph', content: [{ type: 'text', text: note }] }] : [])] }
        : null;
      let dto = await insert({
        // ADR 0377: AI proposals count as “per AI”, inserted lists as “by hand”, files and tools as import
        origin: input.source === 'ai' ? 'ai' : input.source === 'paste' || input.source === 'text' ? 'manual' : 'import',
        title: t.title,
        parentId: t.parentKey ? idByKey.get(t.parentKey) : undefined,
        sectionId: input.sectionId,
        statusId: statusOf(t.columnKey),
        dueDate: t.dueDate ?? undefined,
        startDate: t.startDate,
        priority: t.priority ?? undefined,
        labelIds,
        assigneeIds,
        ...(descriptionDoc ? { descriptionDoc } : { description: description || null }),
      });
      if (t.completed && !dto.completedAt) dto = await updateTaskTx(tx, ctx, dto.id, { expectedVersion: dto.version, patch: { completed: true } }, opId);
      if (t.checklist.length) await insertItems(tx, ctx, opId, dto.id, t.checklist);
      // Counter of the checklist in the result (the event has already sent `emitParentCounts`)
      items.push(t.checklist.length ? await reload(tx, ctx, dto.id) : dto);
      idByKey.set(t.key, dto.id);
    }
    for (const [i, t] of ordered.entries()) {
      if (!t.dependsOn?.length) continue;
      const taskId = idByKey.get(t.key)!;
      await addDependenciesTx(tx, ctx, taskId, t.dependsOn.map(key => idByKey.get(key)!));
      const dto = await reload(tx, ctx, taskId);
      items[i] = dto;
      await emitTask(tx, ctx, opId, dto, { action: 'updated', fields: ['dependencies'] });
    }
    const parents = new Set(ordered.flatMap(t => t.parentKey ? [t.parentKey] : []));
    for (const [i, t] of ordered.entries()) {
      if (parents.has(t.key)) items[i] = await reload(tx, ctx, idByKey.get(t.key)!);
    }
    return { items, statuses: newStatus.size, labels: newLabel.size, skipped, held: held.n, idByKey };
  }
}

/** “Undo” after import: archive only own, not yet archived tasks of this project */
export async function undoImport(ctx: ProjectCtx, input: { opId: string; taskIds: string[] }) {
  const { opId, ...request } = input;
  return runOperation<{ archived: number }>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.import.undo', request: { projectId: ctx.projectId, ...request } }, 200, async (tx: Tx) => {
    const own = await tx
      .select({ id: schema.task.id })
      .from(schema.task)
      .where(and(eq(schema.task.projectId, ctx.projectId), inArray(schema.task.id, input.taskIds), eq(schema.task.createdBy, ctx.actor.id), isNull(schema.task.archivedAt)));
    let archived = 0;
    for (const { id } of own) {
      const row = await taskRepo.getTaskRow(tx, ctx.projectId, id, true);
      if (!row) continue;
      await archiveRow(tx, ctx, opId, row);
      archived++;
    }
    return { archived };
  });
}
