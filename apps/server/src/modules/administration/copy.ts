import { schema, type Tx } from '../../platform/db/index.js';
import { and, eq } from 'drizzle-orm';
import { emptyBrand } from './repository.js';
import { resolveCover } from './service.js';

/** Inside the creating operation: snapshot the picture and focus as the project's own appearance. */
export async function assignProjectCover(tx: Tx, workspaceId: string, projectId: string, cover: string, coverFocus = 50) {
  const [project] = await tx.select({ color: schema.project.color }).from(schema.project).where(and(eq(schema.project.id, projectId), eq(schema.project.workspaceId, workspaceId)));
  if (!project) throw new Error('Projekt für Bildzuordnung fehlt.');
  await tx.insert(schema.appearance).values({ key: `project:${projectId}`, workspaceId, branding: { ...emptyBrand, color: project.color, cover, coverFocus }, version: 1 });
}

/** Freeze inherited pictures in templates too; never copy design-team references. */
export async function copyProjectCover(tx: Tx, workspaceId: string, from: string, to: string) {
  const cover = await resolveCover({ key: `project:${from}`, projectId: from, workspaceId }, tx);
  if (cover) await assignProjectCover(tx, workspaceId, to, cover.value, cover.focus);
}
