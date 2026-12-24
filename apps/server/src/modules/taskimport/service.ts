/*
 * 0.63 „Mehrere Aufgaben auf einmal“ (ADR 0057): Einfügen ins Aufgabenfeld mit Rückfrage und Dialog „Aufgaben
 * importieren …“. EINE Operation: fehlende Status und Labels anlegen, dann jede Aufgabe über `insertTask` (gleiche
 * Regeln wie von Hand: Mitglieder, Zugriffsbereich, Benachrichtigung, Ereignis), Checklisten dazu. Zuordnung in
 * `matchImportTargets` (@werft/domain) – dieselbe Rechnung wie in der Vorschau.
 */
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { ImportTasksInput, ImportTasksResult, TaskDto } from '@werft/contracts';
import { matchImportTargets, type DescriptionNode } from '@werft/domain';
import { unprocessable } from '../../app/errors.js';
import { schema, type Tx } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';
import { membership } from '../projects/repository.js';
import * as taskRepo from '../tasks/repository.js';
import { archiveRow, insertStatus, insertTask, updateTaskTx, reload, type ProjectCtx } from '../tasks/service.js';
import { insertLabel } from '../labels/service.js';
import { insertItems } from '../checklists/service.js';

export async function importTasks(ctx: ProjectCtx & { role: string }, input: ImportTasksInput) {
  const { opId, ...request } = input;
  return runOperation<ImportTasksResult>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId, kind: 'task.import', request: { projectId: ctx.projectId, ...request } }, 201, async (tx) => {
    const { idByKey: _ids, ...result } = await importPlanTx(tx, ctx, opId, input);
    return result;
  });
}

type PlanTask = ImportTasksInput['plan']['tasks'][number] & { descriptionDoc?: DescriptionNode | null };
/** Import plan without request fields; KaBa packages (ADR 0273) add rich descriptions and are not bound to BULK_MAX. */
export type ImportPlanInput = Omit<ImportTasksInput, 'opId' | 'source' | 'plan'> & { plan: Omit<ImportTasksInput['plan'], 'tasks'> & { tasks: PlanTask[] }; source?: ImportTasksInput['source'] };

/** The import itself inside a running operation – same rules as creating tasks by hand. `idByKey`: plan key → task. */
export async function importPlanTx(tx: Tx, ctx: ProjectCtx & { role: string }, opId: string, input: ImportPlanInput): Promise<ImportTasksResult & { idByKey: Map<string, string> }> {
  {
    const { plan } = input;
    const keys = (xs: { key: string }[]) => new Set(xs.map((x) => x.key));
    const cols = keys(plan.columns);
    const labelKeys = keys(plan.labels);
    const memberKeys = keys(plan.members);
    if (keys(plan.tasks).size !== plan.tasks.length || cols.size !== plan.columns.length || labelKeys.size !== plan.labels.length) throw unprocessable('Doppelte Schlüssel im Import.');
    for (const t of plan.tasks) {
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

    // Gäste legen keine Status und Labels an (ADR 0018) – solche Angaben fallen weg und werden gezählt
    let skipped = 0;
    const newStatus = new Map<string, string>();
    if (!guest) {
      for (const s of targets.newStatuses) {
        const last = (await taskRepo.statusesForList(tx, ctx.projectId, list.id)).at(-1);
        // Erledigt-Status ans Ende, alle anderen vor den ersten Erledigt-Status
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

    // Personen: nur Projektmitglieder (Gäste nicht) – Name sonst in der Beschreibung
    const people = new Map<string, string>();
    for (const [key, userId] of Object.entries(input.memberMap)) {
      if (!userId || !memberKeys.has(key)) continue;
      const m = await membership(tx, ctx.projectId, userId);
      if (m && m.role !== 'guest') people.set(key, userId);
    }
    const nameOf = new Map(plan.members.map((m) => [m.key, m.name]));

    const items: TaskDto[] = [];
    const idByKey = new Map<string, string>();
    const held = { n: 0 };
    for (const t of plan.tasks) {
      const labelIds = [...new Set(t.labelKeys.map(labelOf).filter((x): x is string => !!x))];
      if (guest) skipped += t.labelKeys.length - labelIds.length;
      const assigneeIds = [...new Set(t.memberKeys.map((k) => people.get(k)).filter((x): x is string => !!x))];
      const unmapped = t.memberKeys.filter((k) => !people.has(k)).map((k) => nameOf.get(k) ?? k);
      const description = [t.description.trim(), unmapped.length ? `Zuständig laut Import: ${unmapped.join(', ')}` : ''].filter(Boolean).join('\n\n');
      const note = unmapped.length ? `Zuständig laut Import: ${unmapped.join(', ')}` : '';
      const descriptionDoc = t.descriptionDoc
        ? { ...t.descriptionDoc, content: [...(t.descriptionDoc.content ?? []), ...(note ? [{ type: 'paragraph', content: [{ type: 'text', text: note }] }] : [])] }
        : null;
      let dto = await insertTask(tx, ctx, opId, {
        // ADR 0377: KI-Vorschläge zählen als „per KI“, eingefügte Listen als „von Hand“, Dateien und Werkzeuge als Import
        origin: input.source === 'ai' ? 'ai' : input.source === 'paste' || input.source === 'text' ? 'manual' : 'import',
        title: t.title,
        listId: input.listId,
        sectionId: input.sectionId,
        statusId: statusOf(t.columnKey),
        dueDate: t.dueDate ?? undefined,
        startDate: t.startDate,
        priority: t.priority ?? undefined,
        labelIds,
        assigneeIds,
        ...(descriptionDoc ? { descriptionDoc } : { description: description || null }),
      }, undefined, held);
      if (t.completed && !dto.completedAt) dto = await updateTaskTx(tx, ctx, dto.id, { expectedVersion: dto.version, patch: { completed: true } }, opId);
      if (t.checklist.length) await insertItems(tx, ctx, opId, dto.id, t.checklist);
      // Zähler der Checkliste im Ergebnis (das Ereignis hat `emitParentCounts` schon gesendet)
      items.push(t.checklist.length ? await reload(tx, ctx, dto.id) : dto);
      idByKey.set(t.key, dto.id);
    }
    return { items, statuses: newStatus.size, labels: newLabel.size, skipped, held: held.n, idByKey };
  }
}

/** „Rückgängig“ nach dem Import: nur eigene, noch nicht archivierte Aufgaben dieses Projekts archivieren */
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
