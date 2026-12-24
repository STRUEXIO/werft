import { z } from 'zod';
import { opIdSchema, uuidSchema } from './common.js';
import { blueprintModuleSchema, type BlueprintModule, type ProjectPlanDto } from './blueprints.js';
import { PROJECT_TOOLS } from '@werft/domain';
import { daySchema } from './projects.js';

const key = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/);
const name = z.string().trim().min(1).max(80);
export const planRefSchema = z.object({ kind: z.enum(['task', 'page', 'folder', 'event']), id: uuidSchema }).strict();
export const planStepSchema = z.object({ key, title: name, tool: z.enum(['tasks', ...PROJECT_TOOLS]).default('tasks'), creates: z.string().max(1000).default(''), separate: z.string().max(500).optional(), manual: z.boolean().optional(), roleKey: key.nullable().optional(), refs: z.array(planRefSchema).max(30).default([]) }).strict();
export type PlanStep = z.infer<typeof planStepSchema>;
export interface PlanModule {
  key: string; content: BlueprintModule; roles: { key: string; name: string }[]; anchors: { key: string; name: string }[];
  installed: boolean; archived: boolean; revision: number;
  /** ADR 0338: how often a repeatable module was added */
  runs?: number;
  source?: { libraryId: string; version: number };
}
export interface EditableProjectPlanDto { plan: ProjectPlanDto; steps: PlanStep[]; modules: PlanModule[]; published?: Record<string, { id: string; version: number }> }
export interface PlanChoice { kind: 'task' | 'page' | 'folder' | 'event'; id: string; title: string; version: number; roleKey?: string | null; anchorRule?: { due?: { anchor: string; offset: number; unit: 'days' | 'workdays' }; start?: { anchor: string; offset: number; unit: 'days' | 'workdays' } } | null }
const base = { opId: opIdSchema, expectedVersion: z.number().int().positive() };
const selections = { taskIds: z.array(uuidSchema).max(100).default([]), pageIds: z.array(uuidSchema).max(30).default([]), folderIds: z.array(uuidSchema).max(30).default([]) };
export const planManageInput = z.discriminatedUnion('action', [
  z.object({ ...base, action: z.literal('role'), key, name, archived: z.boolean().optional() }).strict(),
  z.object({ ...base, action: z.literal('anchor'), key, name, archived: z.boolean().optional() }).strict(),
  z.object({ ...base, action: z.literal('step'), step: planStepSchema }).strict(),
  z.object({ ...base, action: z.literal('step.remove'), key }).strict(),
  z.object({ ...base, action: z.literal('steps.order'), keys: z.array(key).max(50) }).strict(),
  z.object({ ...base, action: z.literal('module.capture'), key, name, summary: z.string().max(300).default(''), ...selections }).strict(),
  z.object({ ...base, action: z.literal('module.save'), key, content: blueprintModuleSchema, archived: z.boolean().optional() }).strict(),
  z.object({ ...base, action: z.literal('module.import'), releaseId: uuidSchema }).strict(),
]);
export type PlanManageInput = z.infer<typeof planManageInput>;
const rule = z.object({ anchor: key, offset: z.number().int().min(-730).max(730), unit: z.enum(['days', 'workdays']) });
export const planTaskBindingInput = z.object({ ...base, taskId: uuidSchema, taskVersion: z.number().int().positive(), roleKey: key.nullable(), due: rule.nullable(), start: rule.nullable() }).strict();
export const planModulePublishInput = z.object({ ...base, confirmed: z.literal(true) }).strict();
export const planModuleApplyInput = z
  .object({
    ...base,
    roles: z.record(key, key.nullable()).default({}),
    anchors: z.record(key, key.nullable()).default({}),
    /** ADR 0338: label of this run of a repeatable module („Folge 3“, „Bauabschnitt B“) – appended to titles */
    label: z.string().trim().min(1).max(60).optional(),
    /** dates for key dates this run creates anew */
    anchorDates: z.record(key, daySchema).default({}),
  })
  .strict();
export interface PlanBindingPreviewDto { title: string; fromDue: string | null; toDue: string | null; fromStart: string | null; toStart: string | null }
export interface PlanModulePreviewDto { name: string; tasks: number; pages: number; folders: number; lists: number; forms: number; rules: number; events: number; tools: string[]; roles: { key: string; name: string }[]; anchors: { key: string; name: string }[]; installed: boolean }
export interface PlanLibraryModuleDto { id: string; libraryId: string; version: number; name: string; summary: string; tasks: number; pages: number; folders: number }
