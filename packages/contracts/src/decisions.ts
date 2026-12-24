import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- Entscheidungsanfragen (G11 Stufe 1, ADR 0077) ---------- */

/**
 * Entwurf → Offen → Entschieden oder Zurückgezogen. Eine Entscheidung wird nie still überschrieben: eine neue
 * Entscheidung ersetzt die bisherige mit Bezug darauf, die bisherige bleibt lesbar.
 */
export const DECISION_STATES = ['draft', 'open', 'decided', 'withdrawn'] as const;
export type DecisionState = (typeof DECISION_STATES)[number];
export const DECISION_OPTIONS_MAX = 6;

export const decisionOptionSchema = z.object({ id: z.string().min(1).max(40), label: z.string().trim().min(1, 'Bitte die Möglichkeit benennen').max(200) });
export type DecisionOption = z.infer<typeof decisionOptionSchema>;

const fields = {
  question: z.string().trim().min(1, 'Bitte die Frage angeben').max(200),
  context: z.string().trim().max(5000).nullable(),
  options: z.array(decisionOptionSchema).max(DECISION_OPTIONS_MAX, `Höchstens ${DECISION_OPTIONS_MAX} Möglichkeiten`),
  responsibleId: z.string().min(1).max(100),
  dueDate: daySchema.nullable(),
};

export const createDecisionInput = z.object({
  opId: opIdSchema,
  id: uuidSchema,
  question: fields.question,
  context: fields.context.optional(),
  options: fields.options.optional(),
  responsibleId: fields.responsibleId,
  dueDate: fields.dueDate.optional(),
  areaId: uuidSchema.nullable().optional(),
  /** Ursprung: Gesprächsthema */
  topicId: uuidSchema.nullable().optional(),
  /** false = als Entwurf speichern (noch niemand wird gefragt) */
  open: z.boolean().default(true),
});
export const updateDecisionInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf(fields) });
export const openDecisionInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative() });
export const withdrawDecisionInput = z.object({ opId: opIdSchema, reason: z.string().trim().max(500).nullable().optional() });
export const decideRequestInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  optionId: z.string().min(1).max(40).nullable().optional(),
  text: z.string().trim().min(1, 'Bitte die Entscheidung festhalten').max(2000),
  rationale: z.string().trim().max(5000).nullable().optional(),
});
export const decisionTaskInput = z.object({ opId: opIdSchema, title: z.string().trim().min(1).max(500), listId: uuidSchema.optional(), safeList: z.boolean().optional() });

export interface DecisionRecordDto {
  id: string;
  optionId: string | null;
  text: string;
  rationale: string | null;
  decidedBy: string | null;
  decidedAt: string;
  /** ersetzte (frühere) Entscheidung */
  supersedesId: string | null;
}

export interface DecisionRequestDto {
  id: string;
  projectId: string;
  areaId: string | null;
  question: string;
  context: string | null;
  options: DecisionOption[];
  responsibleId: string | null;
  dueDate: string | null;
  state: DecisionState;
  topicId: string | null;
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  withdrawnAt: string | null;
  withdrawReason: string | null;
  version: number;
  /** geltende Entscheidung */
  record: DecisionRecordDto | null;
  /** frühere, ersetzte Entscheidungen (neueste zuerst) */
  history: DecisionRecordDto[];
}
