import { z } from 'zod';
import { SHARE_KINDS, type ShareKind } from '@werft/domain';
import type { SharedPlanDto } from './plans.js';
import type { PublicRunSheetDto } from './runsheets.js';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';
import { JOURNAL_KINDS, type JournalKind } from './journal.js';
import type { PublicBrandDto } from './administration.js';

/**
 * Freigabelinks (P20, ADR 0023): eine Seite, Datei oder Aufgabe für Menschen ohne Konto lesbar machen – mit Ablauf,
 * optionalem Passwort, Widerruf und Protokoll. Nie für Inhalte aus Bereichen „nur fürs Team“.
 */
const passwordSchema = z.string().min(4, 'Mindestens 4 Zeichen').max(200);
/** A drop-off link may upload, but never list, preview or download existing material. */
export const materialShareScopeSchema = z.object({
  view: z.boolean().default(true), download: z.boolean().default(true), upload: z.boolean().default(false),
}).refine(s => s.view || (s.upload && !s.download), { message: 'Nur Dateien abgeben erlaubt keine Downloads.' });
export type MaterialShareScope = z.infer<typeof materialShareScopeSchema>;
export interface SharedMaterialFile {
  id: string; name: string; mime: string; size: number;
  previewUrl: string; officeUrl: string; officePdfUrl: string; downloadUrl: string | null;
}
export interface SharedMaterialPage {
  folders: { id: string; name: string }[]; files: SharedMaterialFile[];
  path: { id: string; name: string }[]; next: number | null;
}
/** Zusätzliche Inhalte sind bei alten Links und älteren API-Clients ausgeschaltet. */
export const taskShareScopeSchema = z.object({
  files: z.boolean().default(false), properties: z.boolean().default(false),
  people: z.boolean().default(false), comments: z.boolean().default(false), subtasks: z.boolean().default(false),
});
export type TaskShareScope = z.infer<typeof taskShareScopeSchema>;
/**
 * ADR 0214: Umfang eines Journal-Links. Ziel ist das ganze Projekt (targetId = Projekt) oder ein Bereich samt
 * Unterbereichen. Leere Arten = alle Arten. Ohne Angabe gelten nur Datum, Art, Titel und Text.
 */
export const journalShareScopeSchema = z.object({
  kinds: z.array(z.enum(JOURNAL_KINDS)).max(JOURNAL_KINDS.length).default([]),
  from: daySchema.nullable().default(null),
  until: daySchema.nullable().default(null),
  /** Namen von Verfassenden und Erwähnten (sonst „Person“) */
  people: z.boolean().default(false),
  /** Bilder im Text und Anhänge */
  attachments: z.boolean().default(false),
  /** Titel verknüpfter Inhalte (nur Text, ohne Sprung ins Projekt) */
  links: z.boolean().default(false),
  /** Bereichsnamen und Bereichsfilter */
  areas: z.boolean().default(false),
  /** Darstellung beim Öffnen – Gäste können umschalten */
  view: z.enum(['visual', 'simple']).default('visual'),
}).refine((s) => !s.from || !s.until || s.from <= s.until, { message: 'Das Enddatum liegt vor dem Anfangsdatum.', path: ['until'] });
export type JournalShareScope = z.infer<typeof journalShareScopeSchema>;
export const journalSharePreviewInput = z.object({ targetId: uuidSchema, journalScope: journalShareScopeSchema });
const labelSchema = z.string().trim().max(80);
export const taskSharePreviewInput = z.object({ targetId: uuidSchema, taskScope: taskShareScopeSchema });

export const createShareInput = z.object({
  opId: opIdSchema,
  kind: z.enum(SHARE_KINDS),
  targetId: uuidSchema,
  /** letzter gültiger Tag (einschließlich); null = ohne Ablauf */
  expiresOn: daySchema.nullable().default(null),
  password: passwordSchema.nullable().default(null),
  /** P22: nur Seiten – wer den Link hat, schreibt ohne Konto mit (Versionen als Rückweg) */
  edit: z.boolean().default(false),
  taskScope: taskShareScopeSchema.optional(),
  materialScope: materialShareScopeSchema.optional(),
  /** ADR 0214: nur Journal – Umfang und Bezeichnung (mehrere Links je Ziel) */
  journalScope: journalShareScopeSchema.optional(),
  label: labelSchema.nullable().default(null),
});
export type CreateShareInput = z.infer<typeof createShareInput>;

export const updateShareInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().positive().optional(),
  patch: patchOf({ expiresOn: daySchema.nullable(), password: passwordSchema.nullable(), edit: z.boolean(), taskScope: taskShareScopeSchema, materialScope: materialShareScopeSchema, journalScope: journalShareScopeSchema, label: labelSchema.nullable() }),
});
export type UpdateShareInput = z.infer<typeof updateShareInput>;

export const unlockShareInput = z.object({ password: z.string().min(1).max(200) });

export interface ShareAccessDto {
  at: string;
  /** Ansehen, Herunterladen, falsches Passwort oder (P22) mitgeschrieben – dann mit Namen */
  result: 'view' | 'download' | 'denied' | 'edit' | 'upload';
  name?: string;
}

/** P22: Name, unter dem jemand ohne Konto über einen Link mitschreibt */
export const linkEditorName = z.string().trim().min(1, 'Bitte einen Namen angeben').max(40);

export interface ShareLinkDto {
  materialScope?: MaterialShareScope | null;
  id: string;
  version: number;
  taskScope: TaskShareScope;
  /** ADR 0214: nur bei Journal-Links */
  journalScope: JournalShareScope | null;
  label: string | null;
  kind: ShareKind;
  targetId: string;
  title: string;
  url: string;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  expiresOn: string | null;
  expired: boolean;
  hasPassword: boolean;
  /** P22: Seite darf über den Link mitgeschrieben werden */
  edit: boolean;
  accessCount: number;
  lastAccessAt: string | null;
  /** darf ändern und zurückziehen (wer ihn erzeugt hat oder die Projektleitung) */
  canManage: boolean;
  /** nur in der Einzelansicht */
  log?: ShareAccessDto[];
}

export interface SharedTaskFile {
  id: string; name: string; size: number; mime: string;
  downloadUrl: string; previewUrl: string; officeUrl: string; officePdfUrl: string;
}
/** Öffentliche Sicht – nur freigegebene Inhalte, keine internen Personen-IDs oder Projektlinks. */
export interface PublicShareDto {
  material?: { scope: MaterialShareScope; maxUploadBytes: number; folder: boolean };
  kind: ShareKind;
  title: string;
  project: string;
  /** Gestaltung des Projekts (Farbe, Logo) – Gastseiten folgen der Optik der App */
  brand?: PublicBrandDto;
  /** `edit`: mitschreiben über `/api/s/:token/collab` (P22) */
  page?: { html: string; updatedAt: string; edit: boolean; pageId: string };
  task?: {
    description: string | null;
    status: string;
    done: boolean;
    startDate: string | null;
    dueDate: string | null;
    milestone: boolean;
    checklist: { text: string; done: boolean }[];
    properties?: { name: string; value: string }[];
    labels?: string[];
    assignees?: string[];
    files?: SharedTaskFile[];
    comments?: { body: string; at: string; author?: string }[];
    subtasks?: { title: string; status: string; done: boolean; dueDate: string | null }[];
  };
  file?: { size: number; mime: string; image: boolean; downloadUrl: string; previewUrl: string | null };
  /** ADR 0214: Journal – Einträge kommen seitenweise über `/api/s/:token/journal` */
  journal?: PublicJournalInfo;
  /** ADR 0342: Ablaufplan – live, ohne Abrufzählung nachgeladen über `dataUrl` */
  runsheet?: PublicRunSheetDto;
  /** ADR 0357: Plan – Zeichnung, Legende, PDF */
  plan?: SharedPlanDto;
}

/** Was ein Journal-Link zeigt; Filter der Ansicht bewegen sich nur innerhalb dieses Umfangs. */
export interface PublicJournalInfo {
  /** null = ganzes Projekt */
  area: string | null;
  kinds: JournalKind[];
  from: string | null;
  until: string | null;
  people: boolean;
  attachments: boolean;
  links: boolean;
  /** nur mit Bereichsnamen: wählbare Bereiche */
  areas: { id: string; name: string }[] | null;
  /** Darstellung beim Öffnen: grafisch (Zeitstrahl, Anrisse) oder einfach (Liste) */
  view: 'visual' | 'simple';
}
export interface PublicJournalFile { name: string; mime: string; size: number; image: boolean; downloadUrl: string; previewUrl: string | null }
export interface PublicJournalEntry {
  key: string;
  title: string;
  kind: JournalKind;
  occurredOn: string;
  /** vom Server erzeugtes, maskiertes HTML aus dem Journaltext */
  html: string;
  /** Fassung > 1: zuletzt geändert */
  updatedAt: string | null;
  area?: string | null;
  author?: string | null;
  files?: PublicJournalFile[];
  /** ADR 0216: Art, Schlüssel (Aufgabe) und Titel – nur mit „Verknüpfte Inhalte“; Herkunft getrennt */
  links?: PublicJournalLink[];
  origin?: PublicJournalLink | null;
}
export interface PublicJournalLink { kind: string; title: string; done: boolean; key?: string | null; taskTitle?: string | null }
export interface PublicJournalPage { items: PublicJournalEntry[]; next: string | null; total: number }

/** Briefing AF26: Empfängervorschau eines Inhalts – tatsächliche Sicht je Person; nur lesen */
export interface AudiencePersonDto {
  userId: string;
  name: string;
  role: 'lead' | 'member' | 'guest';
  /** effektive Stufe für diesen Inhalt; null = sieht ihn nicht */
  level: 'edit' | 'execute' | 'comment' | 'view' | null;
  /** Grund: Leitung, Mitglied, Bereich verborgen, Gast-Ausschnitt, einzeln freigegebene Aufgabe, außerhalb des Gast-Ausschnitts */
  reason: 'lead' | 'member' | 'area-hidden' | 'guest-scope' | 'guest-task' | 'guest-outside';
  areaName: string | null;
}
export interface AudienceDto {
  title: string;
  kind: ShareKind;
  /** Projekteinstellung „Teilen per Link“ */
  sharing: 'members' | 'leads' | 'off';
  /** lässt sich per Link teilen (nicht in einem Bereich „nur fürs Team“) */
  linkable: boolean;
  /** nur für die Projektleitung, sonst null */
  people: AudiencePersonDto[] | null;
}
