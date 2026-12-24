import type { PublicBrandDto } from '@werft/contracts';
import { db } from '../../platform/db/index.js';
import { getProject } from '../projects/repository.js';
import { brandingDto } from './service.js';

/**
 * Design for guest pages (release link, project link, form, status page): effective color and logos of the
 * project – with the same inheritance as in the app (project → team → workspace → instance → Werft).
 */
export async function publicBrand(projectId: string): Promise<PublicBrandDto> {
  const p = await getProject(db, projectId);
  if (!p) return { color: null, logo: null, logoDark: null };
  const d = await brandingDto({ key: `project:${projectId}`, workspaceId: p.workspaceId, projectId });
  return { color: d.effective.color ?? null, logo: d.effective.logo ?? null, logoDark: d.effective.logoDark ?? null };
}

/**
 * ADR 0217: Design of an email project (with inheritance project → team → workspace → instance), otherwise
 * workspace (→ instance), otherwise instance. If everything is missing, the Werft standard applies.
 */
export async function mailBrand(scope: { projectId?: string | null; workspaceId?: string | null }): Promise<PublicBrandDto> {
  if (scope.projectId) return publicBrand(scope.projectId);
  if (scope.workspaceId) {
    const d = await brandingDto({ key: `workspace:${scope.workspaceId}`, workspaceId: scope.workspaceId });
    return { color: d.effective.color ?? null, logo: d.effective.logo ?? null, logoDark: d.effective.logoDark ?? null };
  }
  const d = await brandingDto({ key: 'instance', workspaceId: null });
  return { color: d.effective.color ?? null, logo: d.effective.logo ?? null, logoDark: d.effective.logoDark ?? null };
}
