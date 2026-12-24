import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- Budget & Kosten (W6/G08 Stufe 1, ADR 0082) ---------- */

/**
 * Drei Fragen: Was ist geplant (Position)? Was wurde zugesagt (Kostenzusage, noch keine Zahlung)? Was ist angefallen
 * (Ist-Kosten mit Beleg)? Beträge in Cent (ganzzahlig), EINE Projektwährung, Brutto oder Netto ausdrücklich gewählt.
 * Keine Zahlung, keine Rechnungsstellung, keine Buchhaltungszusage.
 */
export const BUDGET_BASES = ['gross', 'net'] as const;
export type BudgetBasis = (typeof BUDGET_BASES)[number];
/** höchstens 10 Mrd. € in Cent – genug, und sicher im JS-Zahlenbereich */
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
  /** Angebot/Auftrag als vorhandene Datei der Ablage */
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
  /** ADR 0116: für diese Aufgabe */
  taskId: uuidSchema.nullable().optional(),
});
export const updateCommitmentInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf({ ...commitmentFields, cancelled: z.boolean() }), reason: z.string().trim().max(500).optional() });

const expenseFields = {
  title: z.string().trim().min(1, 'Bitte die Ausgabe benennen').max(200),
  amountCents: cents,
  date: daySchema,
  /** Beleg als vorhandene Datei der Ablage – kein zweiter Belegspeicher */
  receiptFileId: uuidSchema.nullable(),
  /** realisiert (teilweise) diese Zusage */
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
  /** ADR 0116: für diese Aufgabe */
  taskId: uuidSchema.nullable().optional(),
});
/** Korrektur: immer mit Grund – der Verlauf hält alt → neu fest */
export const updateExpenseInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf(expenseFields), reason: z.string().trim().min(1, 'Bitte den Grund der Korrektur angeben').max(500) });
export const budgetSettingsInput = z.object({ opId: opIdSchema, basis: z.enum(BUDGET_BASES) });

export interface BudgetSumsDto {
  planCents: number;
  /** aktive Zusagen gesamt */
  committedCents: number;
  /** davon noch nicht durch Ist-Kosten realisiert */
  openCommittedCents: number;
  actualCents: number;
  /** verfügbar = Plan − Ist − offene Zusagen */
  availableCents: number;
}

export interface CommitmentDto {
  id: string;
  lineId: string;
  title: string;
  vendor: string | null;
  amountCents: number;
  /** davon schon als Ist gebucht */
  realizedCents: number;
  openCents: number;
  date: string;
  fileId: string | null;
  fileName: string | null;
  /** ADR 0116: Aufgabe, für die beauftragt wurde (Titel nur, wenn sichtbar) */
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
  /** 0.141 (N05): aus Zeitkosten übernommen – Betrag nur über die Zeit korrigierbar */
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
  /** ADR 0116: verknüpfte Aufgaben (nur sichtbare) – eine Referenz zählt nichts doppelt */
  /** ADR 0139: `shareCents` = der Aufgabe zugeordneter Anteil (null = nur verknüpft, kein Anteil) */
  tasks: { id: string; title: string; shareCents: number | null; shareNote: string | null }[];
  /** ADR 0139: Summe der zugeordneten Anteile (sichtbare wie verborgene Aufgaben) – nur Aufteilung, keine Kosten */
  allocatedCents: number;
}

/** ADR 0116: Kosten an einer Aufgabe – Positionen, die mit ihr verknüpft sind oder für sie Zusagen/Ausgaben haben */
export interface TaskCostsDto {
  currency: string;
  basis: BudgetBasis;
  lines: (BudgetLineDto & { linked: boolean })[];
  /** 0.144: als Kosten übernommene Arbeitszeit dieser Aufgabe (Summe aller Übernahmen inkl. Korrekturen) – getrennt von Anteil und Positionssumme */
  time: { cents: number; minutes: number } | null;
}

/** 0.144: Herkunft einer Ausgabe aus Zeitkosten je Aufgabe – Summe = Betrag der Ausgabe */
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
  /** gleicher Betrag am gleichen Tag in derselben Position – nur ein Hinweis */
  similar: { id: string; title: string }[];
}

/** ADR 0139: Anteil einer Budgetposition für eine Aufgabe (null = Anteil entfernen; Verknüpfung bleibt) */
export const setAllocationInput = z.object({ opId: opIdSchema, cents: z.number().int().min(0).max(100_000_000_000).nullable(), note: z.string().trim().max(200).nullable().optional() });
