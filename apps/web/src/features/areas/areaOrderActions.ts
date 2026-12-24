import type { AreaDto, ProjectDto } from '@werft/contracts';
import { keyBetween } from '@werft/domain';
import { updateProject } from '../project/projectActions.js';
import { moveArea } from './areaCommands.js';
import { areaSiblings } from './areaOrder.js';

export function reorderArea(project: ProjectDto, areas: AreaDto[], id: string, to: number) {
  const area = areas.find(a => a.id === id);
  if (!area && id !== 'allgemein') return;
  const siblings = areaSiblings(areas, area?.parentId ?? null, project.generalAreaPosition);
  const from = siblings.findIndex(a => a.id === id);
  if (from < 0 || to < 0 || to >= siblings.length || from === to) return;
  const rest = siblings.filter(a => a.id !== id);
  const position = keyBetween(rest[to - 1]?.position ?? null, rest[to]?.position ?? null);
  if (!area) return updateProject(project, { generalAreaPosition: position }, { generalAreaPosition: position });
  // Beim ersten Ziehen hinter Allgemein dessen Platz festhalten, bevor der Bereich folgt.
  const general = rest.find(a => a.id === 'allgemein');
  if (general && !project.generalAreaPosition && to > rest.indexOf(general)) {
    updateProject(project, { generalAreaPosition: general.position }, { generalAreaPosition: general.position });
  }
  moveArea(area, area.parentId, rest[to]?.id ?? null, position);
}

