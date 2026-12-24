import { and, eq, inArray, sql } from 'drizzle-orm';
import type { WorkspaceDeletePreviewDto } from '@werft/contracts';
import type { SessionUser } from '../../app/context.js';
import { AppError, badRequest, notFound } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { emitEvent, notifyMeChanged } from '../../platform/events.js';
import { runOperation } from '../../platform/ops.js';
import { enqueueJob, registerJob } from '../../platform/jobs.js';
import * as files from '../../platform/files.js';
import { fingerprint } from '../projects/workspaceMove.js';
import { requireWorkspace } from './policy.js';

type Q = Tx | typeof db;
// Alle dauerhaften Binärinhalte; Projektverschiebungen dürfen dieselben Speicherobjekte weiterverwenden.
const BLOBS = ['file_version', 'attachment', 'talk_attachment', 'doc_asset', 'intake_attachment', 'intake_upload', 'file_preview'] as const;
registerJob('workspace.blobs', async payload => {
  const { keys } = payload as { keys: string[] };
  for (const key of keys) {
    let used = false;
    for (const table of BLOBS) {
      const rows = await db.execute(sql`select 1 from ${sql.identifier(table)} where storage_key = ${key} limit 1`);
      if (rows.length) { used = true; break; }
    }
    if (!used) await files.remove(key);
  }
});

export async function deletePreview(actor: SessionUser, workspaceId: string, q: Q = db): Promise<WorkspaceDeletePreviewDto> {
  const { workspace } = await requireWorkspace(actor, workspaceId, 'admin', q);
  const projects = await q.select().from(schema.project).where(eq(schema.project.workspaceId, workspaceId)).orderBy(schema.project.id);
  const leads = await q.select({ id: schema.projectMember.projectId }).from(schema.projectMember)
    .where(and(eq(schema.projectMember.workspaceId, workspaceId), eq(schema.projectMember.userId, actor.id), eq(schema.projectMember.role, 'lead')));
  const counts: Record<string, number> = {};
  for (const [label, table] of Object.entries({ tasks: 'task', pages: 'doc_page', files: 'file', attachments: 'attachment', topics: 'talk_topic', journal: 'journal_entry', events: 'project_event', contacts: 'project_contact', intake: 'intake_item', timeEntries: 'time_entry', teams: 'team', members: 'workspace_member', invitations: 'invitation', resources: 'project_resource' })) {
    const rows = await q.execute(sql`select count(*)::int as n from ${sql.identifier(table)} where workspace_id = ${workspaceId}`);
    counts[label] = Number(rows[0]?.n ?? 0);
  }
  return { name: workspace.name, counts, projects: projects.map(p => ({ id: p.id, name: p.name, archived: !!p.archivedAt, trashed: !!p.trashedAt, canMove: leads.some(x => x.id === p.id) })),
    fingerprint: fingerprint({ workspace, projects: projects.map(p => [p.id, p.version, p.archivedAt, p.trashedAt]), counts }) };
}

export async function purgeWorkspace(actor: SessionUser, workspaceId: string, input: { opId: string; fingerprint: string; confirmName: string; confirmDelete: true }) {
  if (!/^[0-9a-f-]{36}$/.test(workspaceId)) throw notFound();
  const [existing] = await db.select().from(schema.workspace).where(eq(schema.workspace.id, workspaceId));
  if (existing) await requireWorkspace(actor, workspaceId, 'admin');
  else {
    // Nach erfolgreicher Löschung gibt es keine Mitgliedschaft mehr. Nur dieselbe Person darf ihre eigene
    // quittierte Operation wiederholen; runOperation prüft anschließend auch den gesamten Request-Hash.
    const [receipt] = await db.select().from(schema.operation).where(and(eq(schema.operation.scope, 'instance'), eq(schema.operation.actorId, actor.id), eq(schema.operation.opId, input.opId), eq(schema.operation.kind, 'workspace.purge')));
    if (!receipt?.response) throw notFound();
  }
  const { opId, ...request } = input;
  return runOperation({ scope: 'instance', actorId: actor.id, opId, kind: 'workspace.purge', request: { workspaceId, ...request } }, 200, async tx => {
    await tx.select().from(schema.workspace).where(eq(schema.workspace.id, workspaceId)).for('update');
    const projects = await tx.select({ id: schema.project.id }).from(schema.project).where(eq(schema.project.workspaceId, workspaceId)).orderBy(schema.project.id).for('update');
    const preview = await deletePreview(actor, workspaceId, tx);
    if (input.confirmName.trim() !== preview.name.trim() || input.confirmDelete !== true) throw badRequest('Bitte den Namen der Arbeitsgruppe eingeben und das endgültige Löschen bestätigen.');
    if (input.fingerprint !== preview.fingerprint) throw new AppError(409, 'version_conflict', 'Die Inhalte haben sich geändert. Bitte die Löschvorschau erneut prüfen.');
    const members = await tx.select({ id: schema.workspaceMember.userId }).from(schema.workspaceMember).where(eq(schema.workspaceMember.workspaceId, workspaceId));
    const keys = new Set<string>();
    for (const p of projects) {
      for (const table of BLOBS) {
        const rows = await tx.execute(sql`select storage_key from ${sql.identifier(table)} where project_id = ${p.id} and storage_key is not null`);
        for (const row of rows) keys.add(String(row.storage_key));
      }
    }
    const projectIds = projects.map(p => p.id);
    const linkUsers = projectIds.length ? await tx.select({ id: schema.linkGuest.userId }).from(schema.linkGuest).where(inArray(schema.linkGuest.projectId, projectIds)) : [];
    // workspace_id ohne FK: Ereignisse und Idempotenzdaten enthalten ebenfalls ehemalige Inhalte.
    await tx.delete(schema.event).where(eq(schema.event.workspaceId, workspaceId));
    await tx.delete(schema.operation).where(eq(schema.operation.scope, workspaceId));
    await tx.delete(schema.workspace).where(eq(schema.workspace.id, workspaceId));
    if (linkUsers.length) await tx.delete(schema.user).where(inArray(schema.user.id, linkUsers.map(x => x.id)));
    await enqueueJob(tx, 'workspace.blobs', { keys: [...keys] });
    for (const m of members) await notifyMeChanged(tx, m.id);
    await emitEvent(tx, { scope: { type: 'workspace', id: workspaceId }, workspaceId, type: 'workspace.deleted', actorId: actor.id, opId });
    return { deleted: true, workspaceId, projectIds };
  });
}
