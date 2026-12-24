import type { MaterialShareScope } from '@werft/contracts';
import type { ShareKind } from '@werft/domain';
import { forbidden, unprocessable } from '../../app/errors.js';
import { schema, type Tx } from '../../platform/db/index.js';
import { eq } from 'drizzle-orm';
import { seesTool, stageOf } from '../access/service.js';
import type { ProjectCtx } from '../tasks/service.js';
import { projectSettings } from '../projects/repository.js';

export const materialScopeOf = (link: { materialScope: MaterialShareScope | null }): MaterialShareScope => link.materialScope ?? { view: true, download: true, upload: false };

export async function assertMaterialScope(tx: Tx, ctx: ProjectCtx, kind: ShareKind, target: { areaId: string | null }, scope?: MaterialShareScope) {
  if (kind !== 'file' && kind !== 'folder') {
    if (scope) throw unprocessable('Dateirechte gelten nur für Dateien und Ordner.');
    return;
  }
  const [p] = await tx.select().from(schema.project).where(eq(schema.project.id, ctx.projectId));
  if (!p || ((kind==='folder'||scope) && !projectSettings(p).tools.includes('files')) || !seesTool(ctx.access, 'files') || ctx.access?.preview || (ctx.access && !ctx.access.sees(target.areaId))) throw forbidden();
  if (kind === 'file' && scope && (!scope.view || scope.upload)) throw unprocessable('Einzeldateien erlauben Ansehen und optional Herunterladen.');
  if (scope?.upload && stageOf(ctx.access) !== 'edit') throw forbidden('Hochladen freigeben benötigt Bearbeitungsrecht.');
}
