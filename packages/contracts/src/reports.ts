import { z } from 'zod';
import type { BudgetSumsDto } from './budget.js';
import { opIdSchema, uuidSchema } from './common.js';
import type { GoalState, RiskState } from './goals.js';
import type { ProjectPhase } from '@werft/domain';
import type { ProjectHealthDto } from './projects.js';

/* ---------- Basisplan und Statusbericht (G11, ADR 0091) ---------- */

/**
 * Basisplan: eingefrorener Stand der Termine (Aufgabenfristen, Meilensteine, Termine) zu einem Zeitpunkt. Vergleich
 * zeigt, was sich seitdem verschoben hat – gefiltert nach dem, was die Person heute sieht. Statusbericht: lebende
 * Zusammenfassung aus denselben Objekten (keine zweite Buchführung), ebenso gefiltert; Gäste sehen nur ausdrücklich
 * freigegebene Ziele und Risiken, nie Budget.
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
  /** Tage später (+) bzw. früher (−) als geplant; null, wenn eines fehlt */
  deltaDays: number | null;
  state: 'later' | 'earlier' | 'removed' | 'unplanned' | 'new';
  done: boolean;
}

export interface ReportDto {
  generatedAt: string;
  today: string;
  /** Sicht eines Gastes: nur Freigegebenes */
  guestView: boolean;
  /** darf Basispläne festhalten (Leitung, Mitglieder mit „Bearbeiten“) */
  canBaseline: boolean;
  project: { name: string; phase: ProjectPhase; health: ProjectHealthDto | null; purpose: string | null; startDate: string | null; endDate: string | null };
  tasks: { open: number; done: number; overdue: number };
  milestones: { id: string; title: string; due: string | null; done: boolean; planned: string | null; deltaDays: number | null }[];
  baseline: { id: string; name: string; createdAt: string } | null;
  changes: BaselineChangeDto[];
  decisions: { open: { id: string; title: string; due: string | null }[]; decided: { id: string; title: string; at: string }[] };
  approvalsPending: number;
  goals: { id: string; title: string; unit: string | null; baseline: number | null; target: number | null; current: number | null; state: GoalState }[];
  risks: { id: string; title: string; probability: number; severity: number; state: RiskState; reviewDue: boolean }[];
  budget: BudgetSumsDto | null;
  events: { id: string; title: string; startDay: string; startTime: string | null }[];
}
