import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- Budget & Costs (W6/G08 Level 1, ADR 0082) ---------- */

/**
 * Three questions: What is planned (position)? What has been promised (cost commitment, no payment yet)? What
 * has been incurred (actual costs with document)? Amounts in cents (integer), one Project currency, gross or
 * net explicitly chosen. No payment, no invoicing, no bookkeeping commitment.
 */
export const BUDGET_BASES = ['gross', 'net'] as const;
export type BudgetBasis = (typeof BUDGET_BASES)[number];
/** at most € 10 billion in cents – enough, and certainly in the JS number range */
const cents = z.number().int().min(0).max(1_000_000_000_000);

const lineFields = {
  title: z.string().trim().min(1, 'Bitte die Position benennen').max(200),
  category: z.string().trim().max(80).nullable(),
  planCents: cents,
  responsibleId: z.string().min(1).max(100).nullable(),
  periodStart: daySchema.nullable(),
  periodEnd: daySchema.nullable(),
  note: z.string().trim().max(2000).nullable(),
};
export const createBudgetLineInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  title: lineFields.title,
  category: lineFields.category.optional(),
  planCents: lineFields.planCents,
  responsibleId: lineFields.responsibleId.optional(),
  periodStart: lineFields.periodStart.optional(),
  periodEnd: lineFields.periodEnd.optional(),
  note: lineFields.note.optional(),
  areaId: uuidSchema.nullable().optional(),
});
export const updateBudgetLineInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf(lineFields) });

const commitmentFields = {
  title: z.string().trim().min(1, 'Bitte die Zusage benennen').max(200),
  vendor: z.string().trim().max(200).nullable(),
  amountCents: cents,
  date: daySchema,
  /** Offer/order as an existing file */
  fileId: uuidSchema.nullable(),
};
export const createCommitmentInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  title: commitmentFields.title,
  vendor: commitmentFields.vendor.optional(),
  amountCents: commitmentFields.amountCents,
  date: commitmentFields.date,
  fileId: commitmentFields.fileId.optional(),
  /** ADR 0116: for this task */
  taskId: uuidSchema.nullable().optional(),
});
export const updateCommitmentInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf({ ...commitmentFields, cancelled: z.boolean() }), reason: z.string().trim().max(500).optional() });

const expenseFields = {
  title: z.string().trim().min(1, 'Bitte die Ausgabe benennen').max(200),
  amountCents: cents,
  date: daySchema,
  /** Document as an existing file of the storage – no second document storage */
  receiptFileId: uuidSchema.nullable(),
  /** (partially) fulfilling this commitment */
  commitmentId: uuidSchema.nullable(),
};
export const createExpenseInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  title: expenseFields.title,
  amountCents: expenseFields.amountCents,
  date: expenseFields.date,
  receiptFileId: expenseFields.receiptFileId.optional(),
  commitmentId: expenseFields.commitmentId.optional(),
  /** ADR 0116: for this task */
  taskId: uuidSchema.nullable().optional(),
});
/** Correction: always with reason – the course keeps old → new */
export const updateExpenseInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf(expenseFields), reason: z.string().trim().min(1, 'Bitte den Grund der Korrektur angeben').max(500) });
export const budgetSettingsInput = z.object({ opId: opIdSchema, basis: z.enum(BUDGET_BASES) });

export interface BudgetSumsDto {
  planCents: number;
  /** Total active commitments */
  committedCents: number;
  /** of which not yet realized by actual costs */
  openCommittedCents: number;
  actualCents: number;
  /** Available = Plan – Is – Open commitments */
  availableCents: number;
}

export interface CommitmentDto {
  id: string;
  lineId: string;
  title: string;
  vendor: string | null;
  amountCents: number;
  /** And it was booked as if it were */
  realizedCents: number;
  openCents: number;
  date: string;
  fileId: string | null;
  fileName: string | null;
  /** ADR 0116: Task for which task was assigned (title only if visible) */
  taskId: string | null;
  taskTitle: string | null;
  cancelled: boolean;
  version: number;
}

export interface ExpenseDto {
  id: string;
  lineId: string;
  commitmentId: string | null;
  title: string;
  amountCents: number;
  date: string;
  receiptFileId: string | null;
  receiptName: string | null;
  taskId: string | null;
  taskTitle: string | null;
  /** 0.141 (N05): Accepted from time costs – amount can only be corrected over time */
  origin: 'time' | null;
  version: number;
}

export interface BudgetLineDto {
  id: string;
  projectId: string;
  areaId: string | null;
  title: string;
  category: string | null;
  planCents: number;
  responsibleId: string | null;
  periodStart: string | null;
  periodEnd: string | null;
  note: string | null;
  version: number;
  sums: BudgetSumsDto;
  commitments: CommitmentDto[];
  expenses: ExpenseDto[];
  /** ADR 0116: linked tasks (only visible) – a reference does not count anything twice */
  /** ADR 0139: `shareCents` = share assigned to the task (zero = only linked, no share) */
  tasks: { id: string; title: string; shareCents: number | null; shareNote: string | null }[];
  /** ADR 0139: Sum of allocated shares (visible and hidden tasks) – only division, no costs */
  allocatedCents: number;
}

/** ADR 0116: Costs at a task – items that are linked to it or have commitments/expenses for it */
export interface TaskCostsDto {
  currency: string;
  basis: BudgetBasis;
  lines: (BudgetLineDto & { linked: boolean })[];
  /** 0.144: Working time of this task taken over as costs (sum of all takeovers including corrections) – separate from share and position total */
  time: { cents: number; minutes: number } | null;
}

/** 0.144: Origin of an expense from time costs per task – sum = amount of expense */
export interface ExpenseTimeBreakdownDto {
  expenseId: string;
  amountCents: number;
  rows: { taskId: string | null; title: string | null; hidden: boolean; minutes: number; cents: number }[];
}

export interface BudgetDto {
  currency: string;
  basis: BudgetBasis;
  lines: BudgetLineDto[];
  totals: BudgetSumsDto;
}

export interface ExpenseCreatedDto {
  expense: ExpenseDto;
  /** same amount on the same day in the same position – only an indication */
  similar: { id: string; title: string }[];
}

/** ADR 0139: Proportion of a budget item for a task (zero = remove share; link remains) */
export const setAllocationInput = z.object({ opId: opIdSchema, cents: z.number().int().min(0).max(100_000_000_000).nullable(), note: z.string().trim().max(200).nullable().optional() });
