import { randomUUID } from 'node:crypto';
import { and, eq, inArray, isNull, sql } from 'drizzle-orm';
import { blueprintModuleSchema, blueprintSchema, type EditableProjectPlanDto, type PlanManageInput, type PlanModule, type PlanModulePreviewDto, type PlanLibraryModuleDto } from '@werft/contracts';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent, notifyMeChanged } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { forbidden, notFound, unprocessable, versionConflict } from '../../app/errors.js';
import { requireProject, requireEntity } from '../projects/policy.js';
import * as projects from '../projects/repository.js';
import type { ProjectSettings } from '../projects/schema.js';
import type { ProjectCtx } from '../tasks/service.js';
import { ctxSees, accessFor, seesStructure } from '../access/service.js';
import { flushPage } from '../docs/rooms.js';
import { jsonToMarkdown, stateToJson } from '../docs/richtext.js';
import { projectPlan, insertModule, validateBlueprint } from './service.js';
import { CATALOG } from './catalog.js';
import { calendarOf } from '../workspaces/calendar.js';
import { fromAnchor, todayIn } from '@werft/domain';
import { config } from '../../app/config.js';
import type { z } from 'zod';
import type { planTaskBindingInput, planModuleApplyInput } from '@werft/contracts';
import { planState } from './planState.js';
import { planModuleRelease } from './schema.js';
import * as repo from './manageRepository.js';

export async function lead(ctx: ProjectCtx, q: Tx | typeof db = db) {
  const current = await requireProject(ctx.actor, ctx.projectId, 'lead', q);
  if (current.role !== 'lead') throw forbidden('Den Projektplan verwaltet die Projektleitung.');
  ctx.access = current.access;
  return current;
}

/** Attach a role or relative date to an existing task; unlinking preserves the current absolute date. */
export async function bindTask(ctx: ProjectCtx, input: z.infer<typeof planTaskBindingInput>) {
  await lead(ctx); await checkRefs(ctx, [{ kind: 'task', id: input.taskId }]);
  return runOperation<EditableProjectPlanDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'project.plan.binding', request: { projectId: ctx.projectId, ...input } }, 200, async tx => {
    await lead(ctx, tx);
    const row = await projects.getProject(tx, ctx.projectId, true);
    if (!row) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict({ plan: projectPlan(row) });
    const [task] = await tx.select().from(schema.task).where(and(eq(schema.task.projectId, row.id), eq(schema.task.id, input.taskId), isNull(schema.task.archivedAt))).for('update');
    if (!task || !ctxSees(ctx, task.areaId)) throw notFound();
    if (task.version !== input.taskVersion) throw versionConflict({ plan: projectPlan(row), taskVersion: task.version });
    const role = row.settings?.roles?.find(r => r.key === input.roleKey && !r.archived);
    if (input.roleKey && !role) throw notFound();
    for (const rule of [input.due, input.start]) if (rule && !row.settings?.anchors?.some(a => a.key === rule.anchor && !a.archived)) throw notFound();
    if (input.due && task.eventBinding) throw unprocessable('Diese Fälligkeit ist bereits an einen Termin gebunden. Löse zuerst diese Bindung.');
    const { dueDate, startDate } = await bindingDates(ctx, row, task, input);
    await tx.update(schema.task).set({ roleKey: input.roleKey, anchorRule: input.due || input.start ? { ...(input.due ? { due: input.due } : {}), ...(input.start ? { start: input.start } : {}) } : null, dueDate, startDate, version: task.version + 1, updatedAt: new Date() }).where(eq(schema.task.id, task.id));
    const assigned = await tx.select().from(schema.taskAssignee).where(eq(schema.taskAssignee.taskId, task.id));
    if (!assigned.length && !task.completedAt && role) {
      let candidates: string[] = role.userId ? [role.userId] : [];
      if (role.teamId && !role.userId) { const [team] = await tx.select().from(schema.team).where(and(eq(schema.team.workspaceId, ctx.workspaceId), eq(schema.team.id, role.teamId), eq(schema.team.archived, false))); candidates = team?.memberIds ?? []; }
      for (const uid of candidates) {
        const member = await projects.membership(tx, row.id, uid);
        if (!member || member.role === 'guest') continue;
        const [wm] = await tx.select().from(schema.workspaceMember).where(and(eq(schema.workspaceMember.workspaceId, ctx.workspaceId), eq(schema.workspaceMember.userId, uid), eq(schema.workspaceMember.suspended, false)));
        if (wm && wm.role !== 'guest' && seesStructure(await accessFor(tx, row.id, uid, member.role), task.areaId)) {
          await tx.insert(schema.taskAssignee).values({ projectId: row.id, taskId: task.id, userId: uid }).onConflictDoNothing();
          await notifyMeChanged(tx, uid);
        }
      }
    }
    const state = planState(row.settings ?? {});
    const result = await write(tx, ctx, row, { ...row.settings, planSteps: state.steps, planModules: state.modules }, input.opId);
    await emitEvent(tx, { scope: { type: 'project', id: row.id }, workspaceId: row.workspaceId, actorId: ctx.actor.id, opId: input.opId, type: 'list.merged', area: task.areaId, payload: { projectId: row.id } });
    return result;
  });
}

/** Resolve placeholders before materializing the frozen definition, in one idempotent operation. */
export async function applyModule(ctx: ProjectCtx, key: string, input: z.infer<typeof planModuleApplyInput>) {
  await lead(ctx);
  return runOperation<EditableProjectPlanDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'project.plan.module.apply', request: { projectId: ctx.projectId, key, ...input } }, 200, async tx => {
    await lead(ctx, tx);
    const row = await projects.getProject(tx, ctx.projectId, true);
    if (!row) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict({ plan: projectPlan(row) });
    const state = planState(row.settings ?? {}), module = state.modules.find(m => m.key === key && !m.archived);
    if (!module) throw notFound();
    const repeatable = !!module.content.repeatable;
    if (module.installed && !repeatable) throw unprocessable('Dieser Baustein ist schon ergänzt.');
    // ADR 0338: key dates of one run are always created anew and carry the label of the run
    const instance = new Set((module.content.instanceAnchors ?? []).map(a => a.key));
    const label = repeatable ? input.label : undefined;
    for (const k of Object.keys(input.anchorDates)) if (!instance.has(k)) throw unprocessable('Ein Datum lässt sich nur für Stichtage angeben, die dieser Baustein neu anlegt.', { anchorDates: [k] });
    const settings: ProjectSettings = { ...(row.settings ?? {}), planSteps: state.steps, planModules: state.modules, roles: [...(row.settings?.roles ?? [])], anchors: [...(row.settings?.anchors ?? [])] };
    const roleMap: Record<string, string> = {}, anchorMap: Record<string, string> = {};
    for (const r of module.roles) {
      const target = input.roles[r.key];
      if (target && !settings.roles!.some(x => x.key === target && !x.archived)) throw notFound();
      const own = target === null ? undefined : settings.roles!.find(x => x.key === r.key && !x.archived);
      roleMap[r.key] = target ?? own?.key ?? `r-${randomUUID().replaceAll('-', '')}`;
      if (!target && !own) settings.roles!.push({ key: roleMap[r.key]!, name: r.name, userId: null });
    }
    for (const a of module.anchors) {
      const target = input.anchors[a.key];
      if (target && !settings.anchors!.some(x => x.key === target && !x.archived)) throw notFound();
      const own = target === null || instance.has(a.key) ? undefined : settings.anchors!.find(x => x.key === a.key && !x.archived);
      anchorMap[a.key] = target ?? own?.key ?? `a-${randomUUID().replaceAll('-', '')}`;
      if (!target && !own) settings.anchors!.push({ key: anchorMap[a.key]!, name: named(a.name, label, 60), date: input.anchorDates[a.key] ?? null });
    }
    if (settings.roles!.length > 100 || settings.anchors!.length > 100) throw unprocessable('Höchstens 100 Rollen oder Stichtage je Projekt.');
    const rule = <T extends { anchor: string }>(r: T | undefined): T | undefined => r ? { ...r, anchor: anchorMap[r.anchor] ?? r.anchor } : undefined;
    const c = module.content;
    const material = {
      ...c,
      tasks: c.tasks.map(t => ({ ...t, title: named(t.title, label, 200), ...(t.role ? { role: roleMap[t.role] ?? t.role } : {}), due: rule(t.due), start: rule(t.start) })),
      events: c.events.map(e => ({ ...e, title: named(e.title, label, 200), start: rule(e.start)!, end: rule(e.end) })),
      approvalSteps: c.approvalSteps.map(s => ({ ...s, roles: s.roles.map(r => roleMap[r] ?? r) })),
      ...(label ? { pages: c.pages.map(p => ({ ...p, title: named(p.title, label, 200) })), folders: c.folders.map(f => ({ ...f, name: named(f.name, label, 80) })), lists: c.lists.map(l => ({ ...l, name: named(l.name, label, 80) })) } : {}),
    };
    await insertModule(tx, ctx, { ...row, settings }, key, input.opId, material);
    const next = await projects.getProject(tx, row.id);
    return visibleView(ctx, next!, tx);
  });
}
/** „Folge schneiden · Folge 3“ – the label of a run, within the field's length */
function named(text: string, label: string | undefined, max: number) {
  if (!label) return text;
  const tail = ` · ${label}`;
  return text.slice(0, Math.max(1, max - tail.length)) + tail;
}

export async function editable(ctx: ProjectCtx): Promise<EditableProjectPlanDto> {
  await lead(ctx);
  const row = await projects.getProject(db, ctx.projectId);
  if (!row) throw notFound();
  const all = await repo.releases(db, ctx.workspaceId);
  const published: Record<string, { id: string; version: number }> = {};
  for (const r of all) if (r.sourceProjectId === ctx.projectId && !r.withdrawn && !published[r.sourceKey]) published[r.sourceKey] = { id: r.id, version: r.number };
  return { ...await visibleView(ctx, row), published };
}
const view = (row: typeof schema.project.$inferSelect): EditableProjectPlanDto => ({ plan: projectPlan(row), ...planState(row.settings ?? {}) });

async function visibleView(ctx: ProjectCtx, row: typeof schema.project.$inferSelect, q: Tx | typeof db = db): Promise<EditableProjectPlanDto> {
  const result = view(row);
  return { ...result, steps: await repo.visibleSteps(q, ctx, result.steps) };
}

/** Use the catalog's reference validation for editable definitions as well. */
function validateModule(module: PlanModule, base?: (typeof CATALOG)[number]) {
  try {
    const empty = blueprintSchema.parse({ key: 'T00', contentVersion: 1, schemaVersion: 1, name: module.content.name, category: 'team', summary: '', forWhom: '', result: '', purpose: '', rights: 'R1', rightsText: '', firstStep: '', flow: [], acceptance: '' });
    validateBlueprint({ ...(base ?? empty), tools: [...new Set([...(base?.tools ?? []), ...module.content.tools])], roles: module.roles, anchors: module.anchors, modules: base ? base.modules.map(m => m.key === module.key ? module.content : m) : [module.content] });
  } catch {
    throw unprocessable('Der Baustein enthält ungültige Zuordnungen.');
  }
}

async function write(tx: Tx, ctx: ProjectCtx, row: typeof schema.project.$inferSelect, settings: ProjectSettings, opId: string) {
  const [next] = await tx.update(schema.project).set({ settings, version: row.version + 1 }).where(eq(schema.project.id, row.id)).returning();
  await emitEvent(tx, { scope: { type: 'project', id: row.id }, workspaceId: row.workspaceId, actorId: ctx.actor.id, opId, type: 'project.updated', entityId: row.id, payload: { id: next!.id, name: next!.name, key: next!.key, color: next!.color, archived: !!next!.archivedAt, version: next!.version, ...projects.projectSettings(next!) }, meta: { action: 'project-plan', name: 'Projektplan' } });
  return visibleView(ctx, next!, tx);
}

async function checkRefs(ctx: ProjectCtx, refs: { kind: 'task' | 'page' | 'folder' | 'event'; id: string }[]) {
  for (const ref of refs) {
    const found = await requireEntity(ctx.actor, ref.kind, ref.id);
    if (found.project.id !== ctx.projectId) throw notFound();
  }
}

/** Explicit selections are captured without assignees, comments, attachments, personal fields or internal embeds. */
async function capture(tx: Tx, ctx: ProjectCtx, row: typeof schema.project.$inferSelect, input: Extract<PlanManageInput, { action: 'module.capture' }>): Promise<PlanModule> {
  const content = blueprintModuleSchema.parse({ key: input.key, name: input.name, summary: input.summary });
  const selected = [...new Set(input.taskIds)];
  const tasks = selected.length ? await tx.select().from(schema.task).where(and(eq(schema.task.projectId, row.id), inArray(schema.task.id, selected), isNull(schema.task.archivedAt))) : [];
  if (tasks.length !== selected.length) throw notFound();
  const map = new Map(tasks.map((t, i) => [t.id, `task-${i}`]));
  const usedRoles = new Set<string>(), usedAnchors = new Set<string>();
  const listMap = new Map<string, string>();
  for (const task of tasks) {
    if (!ctxSees(ctx, task.areaId)) throw notFound();
    if (!listMap.has(task.listId)) {
      const listKey = `list-${listMap.size}`;
      listMap.set(task.listId, listKey);
      const [list] = await tx.select().from(schema.taskList).where(and(eq(schema.taskList.projectId, row.id), eq(schema.taskList.id, task.listId)));
      content.lists.push({ key: listKey, name: list?.name ?? input.name });
    }
    const checks = await tx.select().from(schema.checklistItem).where(and(eq(schema.checklistItem.projectId, row.id), eq(schema.checklistItem.taskId, task.id))).orderBy(schema.checklistItem.position);
    const dependencies = await tx.select().from(schema.taskDependency).where(and(eq(schema.taskDependency.projectId, row.id), eq(schema.taskDependency.taskId, task.id)));
    if (task.roleKey) usedRoles.add(task.roleKey);
    for (const r of [task.anchorRule?.due, task.anchorRule?.start]) if (r) usedAnchors.add(r.anchor);
    content.tasks.push({ key: map.get(task.id)!, title: task.title.slice(0, 200), list: listMap.get(task.listId), ...(task.description ? { description: task.description.slice(0, 4000) } : {}), ...(checks.length ? { checklist: checks.slice(0, 30).map(c => c.text.slice(0, 200)) } : {}), ...(task.roleKey ? { role: task.roleKey } : {}), ...(task.anchorRule?.due ? { due: task.anchorRule.due } : {}), ...(task.anchorRule?.start ? { start: task.anchorRule.start } : {}), dependsOn: dependencies.map(d => map.get(d.dependsOnId)).filter((k): k is string => !!k) });
  }
  for (const [i, id] of [...new Set(input.pageIds)].entries()) {
    await checkRefs(ctx, [{ kind: 'page', id }]);
    const [page] = await tx.select().from(schema.docPage).where(and(eq(schema.docPage.projectId, row.id), eq(schema.docPage.id, id), isNull(schema.docPage.archivedAt)));
    if (!page) throw notFound();
    const [c] = await tx.select().from(schema.docContent).where(and(eq(schema.docContent.projectId, row.id), eq(schema.docContent.pageId, id)));
    const clean = (node: ReturnType<typeof stateToJson>): ReturnType<typeof stateToJson> => ({ ...node, marks: node.marks?.filter(m => m.type !== 'link' || /^(https?:\/\/|mailto:)/i.test(String(m.attrs?.href ?? ''))), content: node.content?.filter(n => !['image', 'video', 'werftEmbed', 'pageLink', 'mention'].includes(n.type ?? '')).map(clean) });
    const markdown = c ? jsonToMarkdown(clean(stateToJson(c.state)), page.title).replace(/^# [^\n]*\n+/, '') : '';
    content.pages.push({ key: `page-${i}`, title: page.title.slice(0, 200), body: markdown.slice(0, 8000), format: 'markdown' });
  }
  for (const [i, id] of [...new Set(input.folderIds)].entries()) {
    await checkRefs(ctx, [{ kind: 'folder', id }]);
    const [folder] = await tx.select().from(schema.folder).where(and(eq(schema.folder.projectId, row.id), eq(schema.folder.id, id)));
    if (!folder) throw notFound();
    content.folders.push({ key: `folder-${i}`, name: folder.name });
  }
  content.tools = [...(content.pages.length ? ['docs' as const] : []), ...(content.folders.length ? ['files' as const] : [])];
  return { key: input.key, content, roles: (row.settings?.roles ?? []).filter(r => usedRoles.has(r.key)).map(({ key, name }) => ({ key, name })), anchors: (row.settings?.anchors ?? []).filter(a => usedAnchors.has(a.key)).map(({ key, name }) => ({ key, name })), installed: false, archived: false, revision: 1 };
}

export async function manage(ctx: ProjectCtx, input: PlanManageInput) {
  await lead(ctx);
  if (input.action === 'step') await checkRefs(ctx, input.step.refs);
  if (input.action === 'module.capture') {
    await checkRefs(ctx, [...input.taskIds.map(id => ({ kind: 'task' as const, id })), ...input.pageIds.map(id => ({ kind: 'page' as const, id })), ...input.folderIds.map(id => ({ kind: 'folder' as const, id }))]);
    for (const id of input.pageIds) await flushPage(id);
  }
  return runOperation<EditableProjectPlanDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'project.plan.manage', request: { projectId: ctx.projectId, ...input } }, 200, async tx => {
    await lead(ctx, tx);
    const row = await projects.getProject(tx, ctx.projectId, true);
    if (!row) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict({ plan: projectPlan(row) });
    const state = planState(row.settings ?? {});
    const settings: ProjectSettings = { ...(row.settings ?? {}), planSteps: state.steps, planModules: state.modules };
    if (input.action === 'role' || input.action === 'anchor') {
      const field = input.action === 'role' ? 'roles' : 'anchors';
      const items = settings[field] ?? [];
      const old = items.find(x => x.key === input.key);
      if (!old && items.length >= 100) throw unprocessable('Höchstens 100 Rollen oder Stichtage je Projekt.');
      const next = { ...(old ?? (field === 'roles' ? { key: input.key, userId: null } : { key: input.key, date: null })), name: input.name, ...(input.archived === undefined ? {} : { archived: input.archived }) };
      if (field === 'roles') settings.roles = old ? (settings.roles ?? []).map(x => x.key === input.key ? next as NonNullable<ProjectSettings['roles']>[number] : x) : [...(settings.roles ?? []), next as NonNullable<ProjectSettings['roles']>[number]];
      else settings.anchors = old ? (settings.anchors ?? []).map(x => x.key === input.key ? next as NonNullable<ProjectSettings['anchors']>[number] : x) : [...(settings.anchors ?? []), next as NonNullable<ProjectSettings['anchors']>[number]];
    } else if (input.action === 'step') {
      if (input.step.roleKey && !settings.roles?.some(r => r.key === input.step.roleKey && !r.archived)) throw notFound();
      const at = state.steps.findIndex(s => s.key === input.step.key);
      if (at < 0 && state.steps.length >= 50) throw unprocessable('Höchstens 50 Schritte je Arbeitsweg.');
      if (at < 0) state.steps.push(input.step); else state.steps[at] = input.step;
    } else if (input.action === 'step.remove') settings.planSteps = state.steps.filter(s => s.key !== input.key);
    else if (input.action === 'steps.order') {
      if (input.keys.length !== state.steps.length || new Set(input.keys).size !== state.steps.length || input.keys.some(k => !state.steps.some(s => s.key === k))) throw unprocessable('Die Schrittfolge ist nicht mehr aktuell.');
      settings.planSteps = input.keys.map(k => state.steps.find(s => s.key === k)!);
    } else if (input.action === 'module.capture') {
      const old = state.modules.find(m => m.key === input.key);
      const module = await capture(tx, ctx, row, input);
      if (!old && state.modules.length >= 50) throw unprocessable('Höchstens 50 Bausteine je Projekt.');
      settings.planModules = [...state.modules.filter(m => m.key !== input.key), { ...module, revision: (old?.revision ?? 0) + 1, installed: old?.installed ?? false }];
    } else if (input.action === 'module.save') {
      const old = state.modules.find(m => m.key === input.key);
      if (!old) throw notFound();
      const content = { ...input.content, key: old.key };
      // References must stay within the captured definition; no guessed project IDs or hidden catalog links.
      const base = settings.blueprint ? CATALOG.find(b => b.key === settings.blueprint!.key && b.modules.some(m => m.key === old.key)) : undefined;
      const roleKeys = new Set(content.tasks.flatMap(t => t.role ? [t.role] : []).concat(content.approvalSteps.flatMap(s => s.roles)));
      const anchorKeys = new Set([...content.tasks.flatMap(t => [t.due?.anchor, t.start?.anchor]), ...content.events.flatMap(e => [e.start.anchor, e.end?.anchor])].filter((x): x is string => !!x));
      const roles = [...old.roles, ...(settings.roles ?? []).filter(r => !r.archived && roleKeys.has(r.key) && !old.roles.some(x => x.key === r.key)).map(({ key, name }) => ({ key, name }))];
      const anchors = [...old.anchors, ...(settings.anchors ?? []).filter(a => !a.archived && anchorKeys.has(a.key) && !old.anchors.some(x => x.key === a.key)).map(({ key, name }) => ({ key, name }))];
      validateModule({ ...old, content, roles, anchors }, base);
      const active = new Set<string>(), done = new Set<string>();
      const visit = (key: string) => { if (active.has(key)) throw unprocessable('Die Aufgabenabhängigkeiten enthalten einen Kreis.'); if (done.has(key)) return; active.add(key); for (const dep of content.tasks.find(t => t.key === key)?.dependsOn ?? []) visit(dep); active.delete(key); done.add(key); };
      for (const task of content.tasks) visit(task.key);
      settings.planModules = state.modules.map(m => m.key === old.key ? { ...old, content, roles, anchors, archived: input.archived ?? old.archived, revision: old.revision + 1 } : m);
    } else if (input.action === 'module.import') {
      const release = await repo.release(tx, ctx.workspaceId, input.releaseId);
      if (!release || release.withdrawn) throw notFound();
      if (state.modules.length >= 50) throw unprocessable('Höchstens 50 Bausteine je Projekt.');
      if (state.modules.some(m => m.source?.libraryId === release.libraryId && m.source.version === release.number)) throw unprocessable('Diese Bausteinfassung ist bereits im Projekt.');
      const moduleKey = `m-${randomUUID().replaceAll('-', '')}`;
      state.modules.push({ ...release.definition, key: moduleKey, content: { ...release.definition.content, key: moduleKey }, installed: false, archived: false, source: { libraryId: release.libraryId, version: release.number } });
    }
    return write(tx, ctx, row, settings, input.opId);
  });
}

export async function modulePreview(ctx: ProjectCtx, key: string): Promise<PlanModulePreviewDto> {
  const module = (await editable(ctx)).modules.find(m => m.key === key && !m.archived);
  if (!module) throw notFound();
  const c = module.content;
  return { name: c.name, tasks: c.tasks.length + c.tasks.reduce((n, t) => n + (t.subtasks?.length ?? 0), 0), pages: c.pages.length, folders: c.folders.length, lists: c.lists.length, forms: c.forms.length, rules: c.rules.length, events: c.events.length, tools: c.tools, roles: module.roles, anchors: module.anchors, installed: module.installed };
}

export async function library(workspaceId: string): Promise<PlanLibraryModuleDto[]> {
  const all = await repo.releases(db, workspaceId), seen = new Set<string>();
  return all.filter(r => { if (seen.has(r.libraryId)) return false; seen.add(r.libraryId); return !r.withdrawn; }).map(r => ({ id: r.id, libraryId: r.libraryId, version: r.number, name: r.definition.content.name, summary: r.definition.content.summary, tasks: r.definition.content.tasks.length, pages: r.definition.content.pages.length, folders: r.definition.content.folders.length }));
}

export async function publish(ctx: ProjectCtx, key: string, input: { opId: string; expectedVersion: number; confirmed: true }) {
  await lead(ctx);
  return runOperation<PlanLibraryModuleDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'project.plan.publish', request: { projectId: ctx.projectId, key, ...input } }, 201, async tx => {
    await lead(ctx, tx);
    const row = await projects.getProject(tx, ctx.projectId, true);
    if (!row) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict({ plan: projectPlan(row) });
    const module = planState(row.settings ?? {}).modules.find(m => m.key === key && !m.archived);
    if (!module) throw notFound();
    // A published definition must work independently of the source catalog/project.
    validateModule(module);
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${ctx.workspaceId}/plan-library`}))`);
    const old = (await repo.releases(tx, ctx.workspaceId)).find(r => r.sourceProjectId === ctx.projectId && r.sourceKey === key);
    const libraryId = old?.libraryId ?? randomUUID(), number = (old?.number ?? 0) + 1;
    const [published] = await tx.insert(planModuleRelease).values({ workspaceId: ctx.workspaceId, libraryId, sourceProjectId: ctx.projectId, sourceKey: key, number, definition: { ...module, installed: false, archived: false, source: undefined } }).returning();
    const state = planState(row.settings ?? {});
    await write(tx, ctx, row, { ...row.settings, planSteps: state.steps, planModules: state.modules }, input.opId);
    await emitEvent(tx, { scope: { type: 'workspace', id: ctx.workspaceId }, workspaceId: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, type: 'plan.library.changed', entityId: published!.id, payload: { id: published!.id } });
    return { id: published!.id, libraryId, version: number, name: module.content.name, summary: module.content.summary, tasks: module.content.tasks.length, pages: module.content.pages.length, folders: module.content.folders.length };
  });
}

export async function withdraw(ctx: ProjectCtx, key: string, input: { opId: string; expectedVersion: number; confirmed: true }) {
  await lead(ctx);
  return runOperation<EditableProjectPlanDto>({ scope: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, kind: 'project.plan.withdraw', request: { projectId: ctx.projectId, key, ...input } }, 200, async tx => {
    await lead(ctx, tx);
    const row = await projects.getProject(tx, ctx.projectId, true);
    if (!row) throw notFound();
    if (row.version !== input.expectedVersion) throw versionConflict({ plan: projectPlan(row) });
    await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${`${ctx.workspaceId}/plan-library`}))`);
    const owned = (await repo.releases(tx, ctx.workspaceId)).filter(r => r.sourceProjectId === ctx.projectId && r.sourceKey === key);
    if (!owned.length) throw notFound();
    await tx.update(planModuleRelease).set({ withdrawn: true, version: sql`${planModuleRelease.version} + 1` }).where(and(eq(planModuleRelease.workspaceId, ctx.workspaceId), inArray(planModuleRelease.id, owned.map(r => r.id))));
    const state = planState(row.settings ?? {});
    const result = await write(tx, ctx, row, { ...row.settings, planSteps: state.steps, planModules: state.modules }, input.opId);
    await emitEvent(tx, { scope: { type: 'workspace', id: ctx.workspaceId }, workspaceId: ctx.workspaceId, actorId: ctx.actor.id, opId: input.opId, type: 'plan.library.changed', payload: { id: owned[0]!.libraryId } });
    return result;
  });
}

async function bindingDates(ctx: ProjectCtx, row: typeof schema.project.$inferSelect, task: typeof schema.task.$inferSelect, input: z.infer<typeof planTaskBindingInput>) {
    const anchors = Object.fromEntries((row.settings?.anchors ?? []).map(a => [a.key, a.date]));
    const { isHoliday } = await calendarOf(ctx.workspaceId), today = todayIn(config.timeZone);
    const dateOf = (rule: NonNullable<typeof input.due>) => { const date = anchors[rule.anchor]; const result = date ? fromAnchor(date, rule.offset, rule.unit, isHoliday) : null; return result && result >= today ? result : null; };
    const dueDate = input.due ? dateOf(input.due) : task.dueDate, startDate = input.start ? dateOf(input.start) : task.startDate;
    if (dueDate && startDate && startDate > dueDate) throw unprocessable('Das Startdatum liegt nach der Fälligkeit.');

  return { dueDate, startDate };
}

export async function previewBinding(ctx: ProjectCtx, input: z.infer<typeof planTaskBindingInput>) {
  await lead(ctx); await checkRefs(ctx, [{ kind: 'task', id: input.taskId }]);
  const row = await projects.getProject(db, ctx.projectId);
  if (!row) throw notFound();
  if (row.version !== input.expectedVersion) throw versionConflict({ plan: projectPlan(row) });
  const [task] = await db.select().from(schema.task).where(and(eq(schema.task.projectId, row.id), eq(schema.task.id, input.taskId), isNull(schema.task.archivedAt)));
  if (!task || !ctxSees(ctx, task.areaId)) throw notFound();
  if (task.version !== input.taskVersion) throw versionConflict({ plan: projectPlan(row), taskVersion: task.version });
  if (input.roleKey && !row.settings?.roles?.some(r => r.key === input.roleKey && !r.archived)) throw notFound();
  for (const rule of [input.due, input.start]) if (rule && !row.settings?.anchors?.some(a => a.key === rule.anchor && !a.archived)) throw notFound();
  if (input.due && task.eventBinding) throw unprocessable('Diese Fälligkeit ist bereits an einen Termin gebunden. Löse zuerst diese Bindung.');
  const dates = await bindingDates(ctx, row, task, input);
  return { title: task.title, fromDue: task.dueDate, toDue: dates.dueDate, fromStart: task.startDate, toStart: dates.startDate };
}
