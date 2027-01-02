import { z } from 'zod';
import { uuidSchema } from './common.js';
import type { ActivityDto } from './collab.js';

export const SEARCH_TOOLS = ['tasks', 'docs', 'files', 'talk', 'journal', 'events', 'people', 'intake', 'approvals', 'goals', 'budget', 'resources', 'polls', 'project'] as const;
export const SEARCH_KINDS = ['task', 'page', 'file', 'folder', 'topic', 'journal', 'event', 'contact', 'intake', 'decision', 'goal', 'risk', 'budget', 'shift', 'poll', 'comment', 'project'] as const;
export type SearchKind = typeof SEARCH_KINDS[number];
export type SearchTool = typeof SEARCH_TOOLS[number];
export const SEARCH_ACTIONS = ['created', 'changed', 'completed', 'moved', 'removed', 'commented', 'assigned', 'other'] as const;
export const fullSearchQuery = z.object({
  mode: z.enum(['contents', 'activities']).default('contents'),
  q: z.string().trim().max(200).default(''),
  project: uuidSchema.optional(), workspace: uuidSchema.optional(),
  area: z.union([z.literal('allgemein'), z.string().regex(/^[0-9a-f-]{36}!?$/)]).optional(),
  tool: z.enum(SEARCH_TOOLS).optional(), kind: z.enum(SEARCH_KINDS).optional(),
  person: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/).optional(),
  relation: z.enum(['responsible', 'created']).default('responsible'),
  action: z.enum(SEARCH_ACTIONS).optional(),
  from: z.iso.date().optional(), to: z.iso.date().optional(),
  dateField: z.enum(['updated', 'created', 'due']).default('updated'),
  state: z.enum(['all', 'open', 'done']).default('all'),
  cursor: z.string().max(2000).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(40),
}).refine(v => !v.area || !!v.project, { message: 'area requires project' })
  .refine(v => !v.from || !v.to || v.from <= v.to, { message: 'invalid date range' });
export type FullSearchQuery = z.infer<typeof fullSearchQuery>;
export interface SearchContentHit {
  id: string; kind: SearchKind; tool: SearchTool; projectId: string; projectName: string;
  title: string; areaId: string | null; at: string; completed: boolean | null;
  documentVersion?: number;
  documentPage?: number;
  documentSlide?: number;
  documentSheet?: string;
  excerpt?: string;
  taskKey: string | null; containerId: string | null;
}
export interface SearchActivityHit extends ActivityDto {
  projectId: string; projectName: string; tool: SearchTool; kind: SearchKind;
  target: SearchContentHit | null;
}
export type FullSearchResult = { mode: 'contents'; items: SearchContentHit[]; next: string | null } | { mode: 'activities'; items: SearchActivityHit[]; next: string | null };
export interface SearchOptions {
  projects: { id: string; name: string; workspaceId: string; cursor: number }[];
  people: { id: string; name: string }[];
  areas: { id: string; name: string; parentId: string | null }[];
}
