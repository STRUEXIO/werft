import { z } from 'zod';
import type { BudgetSumsDto } from './budget.js';
import { opIdSchema, uuidSchema } from './common.js';
import type { GoalState, RiskState } from './goals.js';
import type { ProjectPhase } from '@werft/domain';
import type { ProjectHealthDto } from './projects.js';

/* ---------- Basic plan and status report (G11), ADR 0091 ---------- */

/**
 * Basic plan: freezing dates (task deadlines, milestones, dates) at a time. Comparison shows what has shifted
 * since then – filtered according to what the person sees today. Status report: living summary from the same
 * objects (no second accounting), filtered as well; guests see only explicitly shared goals and risks, never
 * budget.
 */
export const createBaselineInput = z.object({ opId: opIdSchema, id: uuidSchema, name: z.string().trim().min(1, 'Bitte den Basisplan benennen').max(120) });

export interface BaselineDto {
  id: string;
  name: string;
  createdAt: string;
  createdBy: string | null;
  tasks: number;
  events: number;
}

export interface BaselineChangeDto {
  kind: 'task' | 'event';
  id: string;
  title: string;
  milestone: boolean;
  planned: string | null;
  current: string | null;
  /** Days later (+) or earlier (−) than planned; zero if one is missing */
  deltaDays: number | null;
  state: 'later' | 'earlier' | 'removed' | 'unplanned' | 'new';
  done: boolean;
}

export interface ReportDto {
  /** First Monday of the four-week workspace window, only for authorized viewers. */
  capacityFrom?: string;
  capacityWarning?: { workspaceId: string; conflicts: { name: string; day: string; minutes: number; alternativeDay?: string }[] };
  generatedAt: string;
  today: string;
  /** View of a guest: only released */
  guestView: boolean;
  /** may establish basic plans (management, members with "editing") */
  canBaseline: boolean;
  project: { name: string; phase: ProjectPhase; health: ProjectHealthDto | null; purpose: string | null; startDate: string | null; endDate: string | null };
  tasks: { open: number; done: number; subOpen: number; subDone: number; overdue: number };
  milestones: { id: string; title: string; due: string | null; done: boolean; planned: string | null; deltaDays: number | null }[];
  baseline: { id: string; name: string; createdAt: string } | null;
  changes: BaselineChangeDto[];
  decisions: { open: { id: string; title: string; due: string | null }[]; decided: { id: string; title: string; at: string }[] };
  approvalsPending: number;
  goals: { id: string; title: string; unit: string | null; baseline: number | null; target: number | null; current: number | null; state: GoalState }[];
  risks: { id: string; title: string; probability: number; severity: number; state: RiskState; reviewDue: boolean }[];
  budget: BudgetSumsDto | null;
  pendingTime?: { deltaCents: number; unratedMinutes: number };
  events: { id: string; title: string; startDay: string; startTime: string | null }[];
}
