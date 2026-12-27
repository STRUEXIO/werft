import { TIME_PATTERN, isTimeZone, type AgentScheduleRule } from '@werft/domain';
import { z } from 'zod';
import { opIdSchema } from './common.js';

export const agentStates = ['queued', 'running', 'waiting', 'review', 'accepted', 'cancelled', 'failed', 'rejected'] as const;
export type AgentFailure = 'configuration' | 'access' | 'quota' | 'timeout' | 'provider' | 'size' | 'runner' | 'storage';
export type AgentState = (typeof agentStates)[number];
export const agentIcons = ['bot', 'pen', 'code', 'search', 'calendar'] as const;
export type AgentIcon = (typeof agentIcons)[number];
export const agentAction = z.strictObject({
  opId: opIdSchema,
  revision: z.strictObject({ runId: z.uuid(), requireReview: z.literal(true).optional(), feedback: z.string().trim().min(1).max(2000) }).optional(),
  mention: z.strictObject({id:z.uuid(), version:z.number().int().positive(), draftId:z.uuid().nullable()}).optional(),
  ruleRevision: z.uuid().nullable().optional(),
  paused: z.boolean().optional(),
  schedule: z.strictObject({
    time: z.string().regex(TIME_PATTERN),
    timeZone: z.string().min(1).max(64).refine(isTimeZone),
    weekdays: z.array(z.number().int().min(0).max(6)).min(1).max(7).refine(days => new Set(days).size === days.length),
  }).optional(),
  dailyAt: z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/).nullable().optional(),
  startOnAssign: z.boolean().optional(),
  assignmentRevision: z.uuid().nullable().optional(),
  action: z.enum([
    'assignmentRule',
    'schedule',
    'assign',
    'unassign',
    'enable',
    'disable',
    'profile',
    'createApi',
    'pair',
    'confirm',
    'revoke',
    'start',
    'cancel',
    'answer',
    'document',
    'accept',
    'reject',
  ]),
  target: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional(),
  instructions: z.string().trim().min(1).max(1500).optional(),
  allowMcp: z.boolean().optional(),
  allowCodex: z.boolean().optional(),
  role: z.string().trim().max(64).optional(),
  icon: z.enum(agentIcons).optional(),
  dailyLimit: z.number().int().min(0).max(9999).nullable().optional(),
  previousLimit: z.number().int().min(0).max(9999).nullable().optional(),
  leadOnly: z.boolean().optional(),
  name: z.string().trim().min(1).max(64).optional(),
  agentId: z.uuid().optional(),
  runId: z.uuid().optional(),
  version: z.number().int().positive().optional(),
  documentTitle: z.string().trim().min(1).max(200).optional(),
  documentArea: z.uuid().nullable().optional(),
  answer: z.string().trim().min(1).max(500).optional(),
});
export type AgentAction = z.infer<typeof agentAction>;
export interface AgentProvider {
  target: string;
  host: string;
  model: string;
  kind: string;
  local?: boolean;
}
export interface AgentAssignment {
  agentId: string;
  revision: string;
  nextStart: string | null;
  schedule: AgentScheduleRule | null;
  skipped: boolean;
}

export interface AgentDraftHistory {
  incomplete: boolean;
  versions: {
    body: string;
    feedback: string | null;
    created: string;
    state: 'review' | 'accepted' | 'rejected';
  }[];
}

export interface AgentReviewPreview {
  /** Absent on initial drafts, null when the source can no longer be verified. */
  previousBody?: string | null;
  body: string;
  agentId: string;
  version: number;
  assignmentRevision: string | null;
}

export interface AgentReview {
  id: string;
  taskId: string;
  title: string;
  name: string;
  created: string;
  mine: boolean;
  stale: boolean;
}

export interface AgentPanel {
  reviews?: AgentReview[];
  mention?: {id:string; version:number; instruction:string; draftId:string|null} | null;
  assignment: AgentAssignment | null;
  schedules?: (AgentAssignment & { taskId: string; title: string; version: number; completed: boolean })[];
  usage: { used: number; limit: number } | null;
  provider: AgentProvider | null;
  providers?: AgentProvider[];
  admin: boolean;
  enabled: boolean;
  agents: {
    id: string;
    name: string;
    role: string;
    icon: AgentIcon;
    dailyLimit: number | null;
    today: number;
    leadOnly: boolean;
    canStart: boolean;
    ruleRevision: string | null;
    startOnAssign: boolean;
    heartbeat: string | null;
    expired: boolean;
    target: string | null;
    instructions: string | null;
    codex: boolean;
    mcp?: boolean;
    device: string | null;
    confirmed: boolean;
    online: boolean;
    fingerprint: string | null;
  }[];
  runs: {
    document?: { areaId: string | null; created: boolean; pageId: string | null };
    taskId: string;
    title: string;
    agentId: string;
    created: string;
    id: string;
    name: string;
    state: AgentState;
    failure?: AgentFailure | null;
    revision?: boolean;
    scheduled: boolean;
    automatic: boolean;
    mine: boolean;
    question: string | null;
    version: number;
  }[];
}

export interface AgentUsageRow {
  channel: 'api' | 'codex' | 'runner';
  model: string | null;
  provider: string | null;
  target: string | null;
  agentId: string | null;
  name: string | null;
  starts: number;
  automatic: number;
  revisions: number;
  measured: number;
  input: number;
  output: number;
}

export interface AgentChatDto {
  project: string;
  agents: { provider?: AgentProvider | null; id: string; name: string; role: string; icon: AgentIcon; startOnAssign: boolean; ruleRevision: string | null; online: boolean; remaining: number | null }[];
  messages: { id: string; createdTask: boolean; taskId: string | null; question: string; answer: string | null; state: 'queued' | 'running' | 'answered' | 'failed' }[];
}
