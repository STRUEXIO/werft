import type { SessionUser } from '../../app/context.js';
import { badRequest, notFound } from '../../app/errors.js';
import { db, type Tx } from '../../platform/db/index.js';
import { requireWorkspace, requireInstanceAdmin } from '../workspaces/policy.js';
import { requireProject } from '../projects/policy.js';
import { getTeam } from './repository.js';
export interface BrandScope {
  key: string;
  workspaceId: string | null;
  projectId?: string;
}
export async function brandScope(user: SessionUser, kind: string, id: string, write: boolean, q: Tx | typeof db = db): Promise<BrandScope> {
  if (kind === 'instance') {
    if (id !== 'instance') throw notFound();
    if (write) requireInstanceAdmin(user);
    return { key: 'instance', workspaceId: null };
  }
  if (!/^[0-9a-f-]{36}$/.test(id)) throw notFound();
  if (kind === 'workspace') {
    await requireWorkspace(user, id, write ? 'admin' : 'guest', q);
    return { key: `workspace:${id}`, workspaceId: id };
  }
  if (kind === 'project') {
    const { project } = await requireProject(user, id, write ? 'lead' : 'member', q);
    return { key: `project:${id}`, workspaceId: project.workspaceId, projectId: id };
  }
  throw badRequest('Unbekannte Gestaltungsebene.');
}
export async function teamBrandScope(user: SessionUser, workspaceId: string, id: string, q: Tx | typeof db = db) {
  await requireWorkspace(user, workspaceId, 'admin', q);
  if (!/^[0-9a-f-]{36}$/.test(id) || !(await getTeam(q, workspaceId, id))) throw notFound();
  return { key: `team:${id}`, workspaceId };
}
