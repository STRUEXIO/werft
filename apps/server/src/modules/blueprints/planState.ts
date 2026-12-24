import type { PlanModule, PlanStep } from '@werft/contracts';
import type { ProjectSettings } from '../projects/schema.js';
import { CATALOG } from './catalog.js';

/** Freeze the available legacy definition once; a newer catalog never replaces project-owned edits. */
export function planState(settings: ProjectSettings): { steps: PlanStep[]; modules: PlanModule[] } {
  const bp = settings.blueprint ? CATALOG.find(b => b.key === settings.blueprint!.key) : undefined;
  const steps = settings.planSteps ?? (bp && settings.blueprint?.contentVersion === bp.contentVersion ? bp.workpath.map((w, i) => ({ ...w, key: `legacy-${i}`, refs: [] })) : []);
  const modules = settings.planModules ?? (bp?.modules.filter(m => !m.onlyFor || m.onlyFor.includes(settings.blueprint!.contentVersion) || settings.blueprint!.modules.includes(m.key)).map(content => ({ key: content.key, content, roles: bp.roles, anchors: [...bp.anchors, ...content.instanceAnchors.map(({ key, name }) => ({ key, name }))], installed: settings.blueprint!.modules.includes(content.key), archived: false, revision: 1 })) ?? []);
  return structuredClone({ steps, modules });
}
