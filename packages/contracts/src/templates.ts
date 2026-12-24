import { z } from 'zod';
import { colorSchema, daySchema } from './projects.js';
import { nameSchema, opIdSchema } from './common.js';

/**
 * Vorlagen und „wie letztes Jahr“ (P17, ADR 0020): ein Projekt duplizieren und wählen, was mitkommt; Termine
 * verschieben sich relativ zum neuen ersten Termin. Kommentare, Verlauf, Gespräche und Dateifassungen nie.
 */
export const duplicateIncludeSchema = z.object({
  tasks: z.boolean().default(true),
  /** Erledigtes: wieder öffnen (Standard) oder weglassen */
  done: z.enum(['reopen', 'skip']).default('reopen'),
  checklists: z.boolean().default(true),
  assignees: z.boolean().default(false),
  members: z.boolean().default(false),
  areas: z.boolean().default(true),
  files: z.boolean().default(true),
  pages: z.boolean().default(true),
  /** ADR 0093: Budgetpositionen (Plan), Ressourcen, Ziele, Risiken – ohne Buchungen, Einsätze, Zeiten, Personen */
  structure: z.boolean().default(true),
});
export type DuplicateInclude = z.infer<typeof duplicateIncludeSchema>;

export const duplicateProjectInput = z.object({
  opId: opIdSchema,
  name: nameSchema,
  color: colorSchema.nullable().optional(),
  /** das neue Projekt gleich als Vorlage anbieten */
  template: z.boolean().default(false),
  include: duplicateIncludeSchema.default(duplicateIncludeSchema.parse({})),
  /** neuer erster Termin; null = Termine unverändert */
  shiftTo: daySchema.nullable().default(null),
  /** ADR 0093: als nächste Ausgabe derselben Serie anlegen */
  series: z.boolean().default(false),
});
export type DuplicateProjectInput = z.infer<typeof duplicateProjectInput>;

/** Vorschau für den Dialog: was es gibt (soweit sichtbar) und der bisher erste Termin */
export interface DuplicateInfoDto {
  name: string;
  /** frühester Beginn/Termin offener (bzw. aller) Aufgaben */
  anchor: string | null;
  counts: { lists: number; tasks: number; done: number; areas: number; folders: number; files: number; pages: number; members: number; budgetLines: number; resources: number; goals: number; risks: number };
  /** ADR 0093: Nummer, die eine neue Ausgabe der Serie bekäme (Quelle ohne Serie = Ausgabe 1, neue = 2) */
  nextEdition: number;
  /** Quelle ist bereits Teil einer Serie */
  inSeries: boolean;
  /** Mitglied des Projekts: alle Optionen; sonst (Vorlage) ohne Personen */
  member: boolean;
}

export interface TemplateDto {
  id: string;
  name: string;
  color: string | null;
  /** selbst Mitglied (Vorlage auch öffnen/bearbeiten) */
  member: boolean;
  /** ADR 0104: veröffentlichte Fassung (unveränderlich) – Nummer und Datum; null = ältere, lebende Vorlage */
  release: { version: number; publishedAt: string } | null;
  /** Mitglied des Entwurfs (dort bearbeiten und neu veröffentlichen) */
  draftId: string | null;
}
