import { copyRules } from '../automations/copy.js';
import { copyProjectCover } from '../administration/copy.js';
import { copyForms } from '../intake/copy.js';
import { copyPolls } from '../polls/copy.js';
import { and, asc, eq, inArray, isNull, sql as dsql } from 'drizzle-orm';
import type { DuplicateInfoDto, DuplicateProjectInput, ProjectDto, TemplateDto } from '@werft/contracts';
import { addDays, daysBetween } from '@werft/domain';
import type { SessionUser } from '../../app/context.js';
import { notFound, unprocessable } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent, notifyMeChanged } from '../../platform/events.js';
import * as storage from '../../platform/files.js';
import { runOperation } from '../../platform/ops.js';
import { accessFor, seesIntake, seesStructure, type Access } from '../access/service.js';
import type { ProjectSettings } from '../projects/schema.js';
import { copyAreas } from '../areas/copy.js';
import { copyChecklists } from '../checklists/copy.js';
import { copyPages } from '../docs/copy.js';
import { protectedShortcuts } from '../files/repository.js';
import { copyFiles } from '../files/copy.js';
import { copyFields, remapEventFields } from '../fields/copy.js';
import { copyLabels, copyTaskLabels } from '../labels/copy.js';
import * as projects from '../projects/repository.js';
import { anchorDay, copyDependencies, copyLists, copyStatuses, copyTasks, sourceTasks } from '../tasks/copy.js';
import { getWorkspace, membership as workspaceMembership } from '../workspaces/repository.js';
import { newMaps, type CopyRun } from './types.js';
import { copyPins } from '../pins/copy.js';
import { copyLinkRoles, copyLinks } from '../links/copy.js';
import { copyEvents, remapBindings } from '../schedule/copy.js';
import { copyBudget, copyAllocations } from '../budget/copy.js';
import { copyResources } from '../resources/copy.js';
import { copyGoals } from '../goals/copy.js';

const { project, projectMember, area, taskList, folder, file, docPage } = schema;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface Source {
  project: typeof project.$inferSelect;
  access: Access;
  /** Member of the source project (otherwise use of a template without membership) */
  member: boolean;
}

/**
 * Who is allowed to copy (ADR 0020)? Project members (no guests) – and for templates, every active workspace
 * member. Without membership, the access of a simple member applies: areas “only for the team” remain hidden.
 */
export async function requireSource(user: SessionUser, projectId: string): Promise<Source> {
  if (!uuid.test(projectId)) throw notFound();
  const p = await projects.getProject(db, projectId);
  if (!p || !(await getWorkspace(db, p.workspaceId))) throw notFound();
  const wm = await workspaceMembership(db, p.workspaceId, user.id);
  if (!wm || wm.suspended || wm.role === 'guest') throw notFound();
  const pm = await projects.membership(db, projectId, user.id);
  if (pm && pm.role !== 'guest') return { project: p, access: await accessFor(db, projectId, user.id, pm.role), member: true };
  if (p.settings?.template === true && !p.archivedAt) return { project: p, access: await accessFor(db, projectId, user.id, 'member'), member: false };
  throw notFound();
}

/** What would happen to the dialog counter, all within the framework of your own access */
export async function duplicateInfo(src: Source): Promise<DuplicateInfoDto> {
  const { access } = src;
  const pid = src.project.id;
  const include = { tasks: true, done: 'reopen', checklists: true, assignees: false, members: false, areas: true, files: true, pages: true, structure: true } as const;
  const tasks = await sourceTasks({ tx: db as unknown as Tx, from: pid, access, include });
  const lists = (await db.select({ areaId: taskList.areaId }).from(taskList).where(and(eq(taskList.projectId, pid), isNull(taskList.archivedAt)))).filter((l) => seesStructure(access, l.areaId));
  const areas = (await db.select({ id: area.id }).from(area).where(eq(area.projectId, pid))).filter((a) => seesStructure(access, a.id));
  const folders = (await db.select({ id: folder.id, areaId: folder.areaId }).from(folder).where(eq(folder.projectId, pid))).filter((f) => access.sees(f.areaId));
  const folderIds = new Set(folders.map((f) => f.id));
  const files = (await db.select({ folderId: file.folderId, remote: schema.fileVersion.remote }).from(file)
    .innerJoin(schema.fileVersion, eq(schema.fileVersion.id, file.currentVersionId)).where(and(eq(file.projectId, pid), isNull(file.deletedAt)))).filter((f) =>
    f.folderId ? folderIds.has(f.folderId) : access.general,
  );
  const protectedLink = await protectedShortcuts(db, files.map(f => f.remote));
  const omittedCloudLinks = files.filter(f => protectedLink(f.remote)).length;
  const pages = (await db.select({ areaId: docPage.areaId }).from(docPage).where(and(eq(docPage.projectId, pid), isNull(docPage.archivedAt)))).filter((p) => access.sees(p.areaId));
  const [m] = await db.select({ n: dsql<number>`count(*)::int` }).from(projectMember).where(and(eq(projectMember.projectId, pid), dsql`${projectMember.role} <> 'guest'`));
  // ADR 0093: Structure (only what the person sees) and series
  const count = async (tbl: typeof schema.budgetLine | typeof schema.projectResource | typeof schema.projectGoal | typeof schema.projectRisk) =>
    (await db.select({ areaId: tbl.areaId }).from(tbl).where(eq(tbl.projectId, pid))).filter((r) => access.sees(r.areaId)).length;
  const budgetSeen = seesIntake(access);
  const structure = {
    budgetLines: budgetSeen ? await count(schema.budgetLine) : 0,
    resources: budgetSeen ? (await db.select({ areaId: schema.projectResource.areaId }).from(schema.projectResource).where(and(eq(schema.projectResource.projectId, pid), eq(schema.projectResource.archived, false)))).filter((r) => access.sees(r.areaId)).length : 0,
    goals: access.guest ? 0 : (await db.select({ areaId: schema.projectGoal.areaId, state: schema.projectGoal.state }).from(schema.projectGoal).where(eq(schema.projectGoal.projectId, pid))).filter((g) => access.sees(g.areaId) && g.state !== 'dropped').length,
    risks: access.guest ? 0 : await count(schema.projectRisk),
  };
  let anchor: string | null = null;
  for (const t of tasks) for (const d of [t.startDate, t.dueDate]) if (d && (!anchor || d < anchor)) anchor = d;
  return {
    name: src.project.name,
    anchor,
    counts: {
      lists: lists.length,
      tasks: tasks.length,
      done: tasks.filter((t) => t.completedAt).length,
      areas: areas.length,
      folders: folders.length,
      files: files.length - omittedCloudLinks,
      omittedCloudLinks,
      pages: pages.length,
      members: src.member ? Number(m?.n ?? 0) : 0,
      ...structure,
    },
    member: src.member,
    nextEdition: await nextEdition(db as unknown as Tx, src.project),
    inSeries: !!src.project.settings?.series,
  };
}

/** ADR 0093: Series of the source (without series: the source becomes issue 1) and next free number in the workspace */
async function nextEdition(q: Tx, from: typeof project.$inferSelect) {
  const id = from.settings?.series?.id ?? from.id;
  const [r] = await q
    .select({ n: dsql<number>`coalesce(max((${project.settings}->'series'->>'edition')::int), 1)::int` })
    .from(project)
    .where(and(eq(project.workspaceId, from.workspaceId), dsql`${project.settings}->'series'->>'id' = ${id}`));
  return Math.max(r?.n ?? 1, from.settings?.series?.edition ?? 1) + 1;
}

/**
 * Duplicate or create a project from a template (P17) Everything in a transaction; files are copied in advance
 * and removed if an error occurs.
 */
export async function duplicateProject(actor: SessionUser, src: Source, input: DuplicateProjectInput, release?: NonNullable<ProjectSettings['templateOf']>) {
  const { opId, ...request } = input;
  const from = src.project;
  const workspaceId = from.workspaceId;
  return runOperation<ProjectDto>({ scope: workspaceId, actorId: actor.id, opId, kind: 'project.duplicate', request: { from: from.id, ...request } }, 201, async (tx) => {
    // P24: a copy starts as “planned”; the period travels with the new start date (otherwise open)
    // Stage E: an emergency block is part of the original incident – the copy starts without a block
    // ADR 0093: new edition of a series – source without series becomes issue 1 (under lock: no double number)
    let series: ProjectSettings['series'] = null;
    if (input.series) {
      const src = (await projects.getProject(tx, from.id, true))!;
      const sid = src.settings?.series?.id ?? src.id;
      await tx.execute(dsql`select pg_advisory_xact_lock(hashtext(${`series:${sid}`}))`);
      if (!src.settings?.series) {
        const s1 = { ...(src.settings ?? {}), series: { id: sid, edition: 1 } };
        const [u] = await tx.update(project).set({ settings: s1, version: dsql`${project.version} + 1` }).where(eq(project.id, src.id)).returning();
        await emitEvent(tx, { scope: { type: 'project', id: src.id }, workspaceId, type: 'project.updated', actorId: actor.id, opId: null, entityId: src.id, payload: { id: src.id, name: u!.name, key: u!.key, color: u!.color, archived: !!u!.archivedAt, version: u!.version, ...projects.projectSettings(u!) } });
      }
      series = { id: sid, edition: await nextEdition(tx, { ...src, settings: { ...(src.settings ?? {}), series: { id: sid, edition: src.settings?.series?.edition ?? 1 } } }) };
    }
    const settings: ProjectSettings = { ...(from.settings ?? {}), health: null, template: input.template, phase: 'planned', startDate: null, endDate: null, externalLock: null, series, templateRelease: null, templateOf: release ?? null };
    const [row] = await tx
      .insert(project)
      .values({ workspaceId, name: input.name, key: await projects.newProjectKey(tx, workspaceId, input.name), color: input.color === undefined ? from.color : input.color, settings, createdBy: actor.id })
      .returning();
    const to = row!.id;
    await copyProjectCover(tx, workspaceId, from.id, to);
    // ADR 0104: a published version has no members – no one can change it
    const members = new Set<string>(release ? [] : [actor.id]);
    if (!release) await tx.insert(projectMember).values({ workspaceId, projectId: to, userId: actor.id, role: 'lead' });
    // Members only who is in the project; guests never (releases apply per project)
    if (input.include.members && src.member) {
      const others = await tx
        .select({ userId: projectMember.userId, role: projectMember.role })
        .from(projectMember)
        .innerJoin(schema.workspaceMember, and(eq(schema.workspaceMember.userId, projectMember.userId), eq(schema.workspaceMember.workspaceId, workspaceId)))
        .where(and(eq(projectMember.projectId, from.id), dsql`${projectMember.role} <> 'guest'`, dsql`${schema.workspaceMember.role} <> 'guest'`, eq(schema.workspaceMember.suspended, false)));
      const add = others.filter((o) => o.userId !== actor.id);
      if (add.length) await tx.insert(projectMember).values(add.map((o) => ({ workspaceId, projectId: to, userId: o.userId, role: o.role })));
      add.forEach((o) => members.add(o.userId));
    }
    const include = { ...input.include, assignees: input.include.assignees && src.member && input.include.members };
    const run: CopyRun = { tx, from: from.id, to, workspaceId, actorId: actor.id, access: src.access, include, shiftDays: 0, maps: newMaps(), members, stored: [], fromTemplate: from.settings?.template === true };
    if (input.shiftTo && include.tasks) {
      // Reference as shown in the dialog: all visible tasks, even if done is omitted
      const anchor = await anchorDay({ ...run, include: { ...include, done: 'reopen' } });
      if (anchor) run.shiftDays = daysBetween(anchor, input.shiftTo);
    }
    // Templates G05: Deadlines migrate by the same distance; roles remain occupied only if the person comes along
    if (settings.anchors?.length) settings.anchors = settings.anchors.map((a) => ({ ...a, date: a.date && input.shiftTo ? addDays(a.date, run.shiftDays) : a.date }));
    if (settings.roles?.length) settings.roles = settings.roles.map((r) => ({ ...r, userId: release ? null : r.userId && members.has(r.userId) ? r.userId : null, ...(release ? { teamId: null } : {}) }));
    if (settings.anchors?.length || settings.roles?.length) {
      await tx.update(project).set({ settings }).where(eq(project.id, to));
      row!.settings = settings;
    }
    if (input.shiftTo && (from.settings?.startDate || from.settings?.endDate)) {
      // Without tasks dates, the new start refers to the start of the project
      const shift = run.shiftDays || (from.settings?.startDate ? daysBetween(from.settings.startDate, input.shiftTo) : 0);
      const move = (d: string | null | undefined) => (d ? addDays(d, shift) : null);
      settings.startDate = move(from.settings?.startDate);
      settings.endDate = move(from.settings?.endDate);
      await tx.update(project).set({ settings }).where(eq(project.id, to));
      row!.settings = settings;
    }
    try {
      await copyAreas(run);
      await copyLists(run);
      await copyStatuses(run);
      await copyLabels(run);
      await copyFields(run);
      await copyTasks(run);
      await copyTaskLabels(run);
      await copyDependencies(run);
      if (include.checklists) await copyChecklists(run);
      await copyFiles(run);
      await copyPages(run);
      await copyPins(run);
      await copyEvents(run);
      await remapBindings(run);
      await remapEventFields(run);
      await copyBudget(run);
      await copyAllocations(run);
      await copyResources(run);
      await copyGoals(run);
      await copyLinks(run);
      await copyLinkRoles(run);
      await copyForms(run);
      await copyPolls(run);
      await copyRules(run);
      if (settings.planSteps) {
        settings.planSteps = settings.planSteps.map(step => ({ ...step, refs: step.refs.flatMap(ref => { const id = run.maps[ref.kind].get(ref.id); return id ? [{ ...ref, id }] : []; }) }));
        await tx.update(project).set({ settings }).where(eq(project.id, to));
        row!.settings = settings;
      }
    } catch (e) {
      await Promise.all(run.stored.map((k) => storage.remove(k).catch(() => undefined)));
      throw e;
    }
    await emitEvent(tx, {
      scope: { type: 'project', id: to },
      workspaceId,
      type: 'project.updated',
      actorId: actor.id,
      opId,
      entityId: to,
      payload: { id: to, name: row!.name, key: row!.key, color: row!.color, archived: false, version: row!.version, ...projects.projectSettings(row!) },
    });
    for (const u of members) await notifyMeChanged(tx, u);
    return projects.toProjectDto(row!, 'lead');
  });
}

/** Templates in the Workspace (for all members, not for guests) – published versions and older living templates */
export async function templates(workspaceId: string, userId: string): Promise<TemplateDto[]> {
  const rows = await db
    .select({ id: project.id, name: project.name, color: project.color, settings: project.settings, member: dsql<boolean>`exists (select 1 from ${projectMember} m where m.project_id = ${project.id} and m.user_id = ${userId} and m.role <> 'guest')` })
    .from(project)
    .where(and(eq(project.workspaceId, workspaceId), isNull(project.archivedAt), dsql`(${project.settings}->>'template')::boolean is true`))
    .orderBy(asc(project.name));
  const drafts = rows.map((r) => r.settings?.templateOf?.draftId).filter((x): x is string => !!x);
  const mine = new Set(
    drafts.length ? (await db.select({ id: projectMember.projectId }).from(projectMember).where(and(eq(projectMember.userId, userId), inArray(projectMember.projectId, drafts), dsql`${projectMember.role} <> 'guest'`))).map((m) => m.id) : [],
  );
  return rows.map((r) => {
    const rel = r.settings?.templateOf ?? null;
    return { id: r.id, name: r.name, color: r.color, member: !!r.member, release: rel ? { version: rel.version, publishedAt: rel.publishedAt } : null, draftId: rel && mine.has(rel.draftId) ? rel.draftId : null };
  });
}

/**
 * ADR 0104: Publish template – the draft (this project) remains editable; publishes a cleaned, immutable
 * version (copy without members, responsible, comments, history); archives the previous version; projects
 * already created from it remain unaffected; an older “living” template (the project itself offered) becomes
 * the draft.
 */
export async function publishTemplate(actor: SessionUser, src: Source, opId: string): Promise<{ id: string; version: number }> {
  const draft = src.project;
  if (draft.settings?.templateOf) throw unprocessable('Eine veröffentlichte Fassung kann nicht erneut veröffentlicht werden.');
  const version = (draft.settings?.templateRelease?.version ?? 0) + 1;
  const publishedAt = new Date().toISOString();
  const r = await duplicateProject(
    actor,
    src,
    { opId, name: draft.name, color: draft.color, template: true, include: { tasks: true, done: 'reopen', checklists: true, assignees: false, members: false, areas: true, files: true, pages: true, structure: true }, shiftTo: null, series: false },
    { draftId: draft.id, version, publishedAt },
  );
  const releaseId = (r.body as { id: string }).id;
  await db.transaction(async (tx) => {
    const cur = (await projects.getProject(tx, draft.id, true))!;
    if (cur.settings?.templateRelease?.id === releaseId) return; // Repeat the same operation
    const prev = cur.settings?.templateRelease?.id;
    if (prev) await tx.update(project).set({ archivedAt: new Date(), settings: dsql`${project.settings} || '{"template": false}'::jsonb` }).where(eq(project.id, prev));
    const rel = (await projects.getProject(tx, releaseId))!;
    const settings: ProjectSettings = { ...(cur.settings ?? {}), template: false, templateRelease: { id: releaseId, version: rel.settings!.templateOf!.version, publishedAt: rel.settings!.templateOf!.publishedAt, publishedBy: actor.id } };
    const [u] = await tx.update(project).set({ settings, version: cur.version + 1 }).where(eq(project.id, cur.id)).returning();
    await emitEvent(tx, { scope: { type: 'project', id: cur.id }, workspaceId: cur.workspaceId, type: 'project.updated', actorId: actor.id, opId: null, entityId: cur.id, payload: { id: cur.id, name: u!.name, key: u!.key, color: u!.color, archived: !!u!.archivedAt, version: u!.version, ...projects.projectSettings(u!) }, meta: { action: 'template-published', name: `Fassung ${rel.settings!.templateOf!.version}` } });
  });
  const after = (await projects.getProject(db, draft.id))!;
  return { id: releaseId, version: after.settings!.templateRelease!.version };
}

/** ADR 0104: no longer offer – the published version is archived, the draft remains */
export async function unpublishTemplate(actor: SessionUser, draftId: string) {
  await db.transaction(async (tx) => {
    const cur = (await projects.getProject(tx, draftId, true))!;
    const rel = cur.settings?.templateRelease?.id;
    if (rel) await tx.update(project).set({ archivedAt: new Date(), settings: dsql`${project.settings} || '{"template": false}'::jsonb` }).where(eq(project.id, rel));
    const settings: ProjectSettings = { ...(cur.settings ?? {}), template: false, templateRelease: null };
    const [u] = await tx.update(project).set({ settings, version: cur.version + 1 }).where(eq(project.id, cur.id)).returning();
    await emitEvent(tx, { scope: { type: 'project', id: cur.id }, workspaceId: cur.workspaceId, type: 'project.updated', actorId: actor.id, opId: null, entityId: cur.id, payload: { id: cur.id, name: u!.name, key: u!.key, color: u!.color, archived: !!u!.archivedAt, version: u!.version, ...projects.projectSettings(u!) }, meta: { action: 'template-unpublished', name: cur.name } });
  });
}

/**
 * Proposal templates (ADR 0062): check before offering what never comes along and where personal data could be.
 * Reading in, only for project management; the copy itself leaves out people, guest accesses and links anyway.
 */
export async function templateCheck(projectId: string): Promise<{ items: { kind: 'people' | 'external' | 'dates' | 'history' | 'personal'; text: string }[] }> {
  const one = async (q: ReturnType<typeof dsql>) => {
    const r = (await db.execute(q)) as unknown as { rows?: Record<string, unknown>[] } | Record<string, unknown>[];
    const rows = Array.isArray(r) ? r : (r.rows ?? []);
    return Number(rows[0]?.n ?? 0);
  };
  const items: { kind: 'people' | 'external' | 'dates' | 'history' | 'personal'; text: string }[] = [];
  const assigned = await one(dsql`select count(distinct a.task_id)::int as n from task_assignee a join task t on t.id = a.task_id where a.project_id = ${projectId} and t.archived_at is null and t.completed_at is null`);
  if (assigned) items.push({ kind: 'people', text: `${assigned} offene Aufgaben haben Zuständige. Beim Verwenden kommen Personen nur mit, wenn ausdrücklich gewählt.` });
  const guests = await one(dsql`select count(*)::int as n from project_member where project_id = ${projectId} and role = 'guest'`);
  const plinks = await one(dsql`select count(*)::int as n from project_link where project_id = ${projectId} and revoked_at is null`);
  const slinks = await one(dsql`select count(*)::int as n from share_link where project_id = ${projectId} and revoked_at is null`);
  if (guests + plinks + slinks) items.push({ kind: 'external', text: `${guests} Gäste, ${plinks} Projektlinks und ${slinks} Freigabelinks – sie kommen nie in ein neues Projekt mit.` });
  const dated = await one(dsql`select count(*)::int as n from task where project_id = ${projectId} and archived_at is null and (due_date is not null or start_date is not null) and anchor_rule is null`);
  if (dated) items.push({ kind: 'dates', text: `${dated} Aufgaben haben feste Termine. Beim Verwenden lassen sie sich um einen neuen ersten Termin verschieben.` });
  const history = await one(dsql`select ((select count(*) from comment c join task t on t.id = c.task_id where t.project_id = ${projectId}) + (select count(*) from talk_topic where project_id = ${projectId} and deleted_at is null) + (select count(*) from journal_entry where project_id = ${projectId}))::int as n`);
  if (history) items.push({ kind: 'history', text: 'Kommentare, Gespräche, Journal, Verlauf und frühere Dateifassungen kommen nicht mit.' });
  const personal = await one(dsql`select ((select count(*) from task where project_id = ${projectId} and archived_at is null and (coalesce(description,'') ~* '[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}' or coalesce(description,'') ~ '\\+?[0-9][0-9 /()-]{7,}[0-9]'))
    + (select count(*) from doc_content d join doc_page p on p.id = d.page_id where p.project_id = ${projectId} and p.archived_at is null and (d.text ~* '[a-z0-9._%+-]+@[a-z0-9.-]+\\.[a-z]{2,}' or d.text ~ '\\+?[0-9][0-9 /()-]{7,}[0-9]')))::int as n`);
  if (personal) items.push({ kind: 'personal', text: `${personal} Aufgaben oder Notizen enthalten E-Mail-Adressen oder Telefonnummern. Vor dem Anbieten prüfen – Inhalte werden mitkopiert.` });
  return { items };
}
