import { z } from 'zod';
import { isProjectPhotoUrl } from './projectPhotos.js';
import { FIELD_KINDS, PLAN_PRESETS, PROJECT_TOOLS, STATUS_CATEGORIES } from '@werft/domain';
import { colorSchema, colorValueSchema, daySchema, repeatSchema } from './projects.js';
import { fieldOptionSchema } from './fields.js';
import { viewFiltersSchema } from './views.js';
import { nameSchema, opIdSchema } from './common.js';
import type { ProjectDto } from './projects.js';
import { formFieldSchema } from './intake.js';
import { RECIPE_KEYS } from './automations.js';

/**
 * Vorlagenkatalog G01/G05/G13 (ADR 0062): mitgelieferte, versionierte Vorlagen als validiertes Manifest. Ein Manifest
 * beschreibt einen Arbeitszusammenhang (Notizen, Aufgaben, Ordner, Beziehungen), Fachrollen und benannte Stichtage;
 * beim Verwenden entstehen normale Werft-Inhalte mit neuen IDs. Logische Schlüssel (`key`) gelten nur im Manifest.
 * Keine echten Personen, keine Gastlinks, keine aktiven Regeln oder Empfänger.
 */
export const BLUEPRINT_CATEGORIES = ['team', 'events', 'education', 'club', 'communication', 'design', 'it', 'people', 'service', 'steering'] as const;
export type BlueprintCategory = (typeof BLUEPRINT_CATEGORIES)[number];
/**
 * ADR 0337: industries as a second axis beside the kind of work. A template may name up to four; templates without an
 * industry are general and always listed. The administration can hide industries from the catalog (never from
 * existing projects or direct links).
 */
export const BLUEPRINT_INDUSTRIES = [
  'construction', 'architecture', 'gardening', 'it', 'agency', 'photography', 'media', 'wedding', 'public', 'realestate',
  'insurance', 'automotive', 'hospitality', 'healthcare', 'legal', 'manufacturing', 'energy', 'nonprofit', 'education',
] as const;
export type BlueprintIndustry = (typeof BLUEPRINT_INDUSTRIES)[number];
/** Catalog keys: T01–T999 */
export const BLUEPRINT_KEY = /^T\d{2,3}$/;
export const blueprintIndustriesInput = z.object({ opId: opIdSchema, hidden: z.array(z.enum(BLUEPRINT_INDUSTRIES)).max(BLUEPRINT_INDUSTRIES.length) }).strict();
export interface BlueprintIndustriesDto {
  hidden: BlueprintIndustry[];
  /** templates per industry in the shipped catalog */
  counts: Partial<Record<BlueprintIndustry, number>>;
}
export const RIGHTS_PROFILES = ['R1', 'R2', 'R3', 'R4', 'R5'] as const;
export type RightsProfile = (typeof RIGHTS_PROFILES)[number];

const key = z.string().regex(/^[a-z][a-z0-9-]{0,40}$/);
/** Termin relativ zu einem benannten Stichtag; Werktage = Montag–Freitag ohne Feiertage der Arbeitsgruppe (ADR 0102) */
export const anchorRuleSchema = z.object({ anchor: key, offset: z.number().int().min(-730).max(730), unit: z.enum(['days', 'workdays']).default('days') });
export type AnchorRule = z.infer<typeof anchorRuleSchema>;

const ref = z.object({ kind: z.enum(['task', 'page', 'folder', 'event', 'goal', 'risk', 'budget']), key });

export const blueprintTaskSchema = z.object({
  key,
  title: z.string().min(1).max(200),
  list: key.optional(),
  description: z.string().max(4000).optional(),
  checklist: z.array(z.string().min(1).max(200)).max(30).optional(),
  subtasks: z.array(z.string().min(1).max(200)).max(20).optional(),
  due: anchorRuleSchema.optional(),
  start: anchorRuleSchema.optional(),
  /**
   * ADR 0118: Vorbereitung für einen Termin der Vorlage – zusätzlich zu `due` (gleicher Stichtag wie der Termin): die
   * Aufgabe ist an den Termin gebunden (ADR 0114), wandert mit ihm und zeigt „Vorbereitung für“.
   */
  bind: key.optional(),
  milestone: z.boolean().optional(),
  /** Fachrolle (Platzhalter) – wer sie übernimmt, wird zuständig; Rechte ändern sich dadurch nicht */
  role: key.optional(),
  dependsOn: z.array(key).max(10).optional(),
  /** 0.98 (ADR 0098): Einordnung – Abschnitt der Liste, Labels und Werte eigener Felder der Vorlage, Priorität, Wiederholung */
  section: key.optional(),
  labels: z.array(key).max(10).optional(),
  priority: z.number().int().min(1).max(4).optional(),
  fields: z.record(key, z.union([z.string().max(200), z.number(), z.boolean()])).optional(),
  repeat: repeatSchema.optional(),
  /**
   * ADR 0345: first due date on a calendar day – the next of these months (day clipped to the month's end) on or after
   * installation. For yearly or seasonal work („jedes Jahr im März“); never together with `due`.
   */
  onDate: z
    .object({ months: z.array(z.number().int().min(1).max(12)).min(1).max(12), day: z.number().int().min(1).max(31) })
    .refine((x) => new Set(x.months).size === x.months.length, 'Monate doppelt')
    .optional(),
});
export type BlueprintTask = z.infer<typeof blueprintTaskSchema>;

/** ADR 0345: next calendar date on or after `from` (YYYY-MM-DD) in one of `months` on `day` (clipped to the month's end) */
export function nextOnDate(from: string, onDate: { months: number[]; day: number }): string {
  let y = Number(from.slice(0, 4));
  for (let i = 0; i < 26; i++) {
    const m = ((Number(from.slice(5, 7)) - 1 + i) % 12) + 1;
    if (i > 0 && m === 1) y++;
    if (!onDate.months.includes(m)) continue;
    const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
    const d = `${y}-${String(m).padStart(2, '0')}-${String(Math.min(onDate.day, last)).padStart(2, '0')}`;
    if (d >= from) return d;
  }
  return from;
}

export const blueprintPageSchema = z.object({
  key,
  title: z.string().min(1).max(200),
  area: key.optional(),
  /** einfache Gliederung: „# “, „## “, „- “ (Liste), „[ ] “ (Prüfpunkt), sonst Absatz; Leerzeile trennt */
  body: z.string().max(8000),
  /** Captured notes preserve rich formatting through the existing Markdown importer. */
  format: z.literal('markdown').optional(),
});

/**
 * W5 (ADR 0074): Termin einer Vorlage – Tage relativ zu Stichtagen (`start`, optional `end`), ganztägig oder mit
 * Uhrzeit (Zone der Installation). Ohne gesetzten Stichtag entsteht ein Entwurf; die Regel bleibt erhalten und der Termin
 * wandert mit dem Stichtag (von Hand verschobene bleiben).
 */
const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
export const blueprintEventSchema = z.object({
  key,
  title: z.string().min(1).max(200),
  start: anchorRuleSchema,
  end: anchorRuleSchema.optional(),
  startTime: timeOfDay.optional(),
  endTime: timeOfDay.optional(),
  location: z.string().max(200).optional(),
  area: key.optional(),
});
export type BlueprintEvent = z.infer<typeof blueprintEventSchema>;
/** Regel am Termin (gespeichert in `project_event.anchor_rule`) */
export interface EventAnchorRule {
  start: AnchorRule;
  end?: AnchorRule;
  startTime?: string;
  endTime?: string;
}

/**
 * Ergänzungsbericht „Vorlagen-Kompatibilität“: Fähigkeiten statt bloßem „Modul vorhanden“. `available` = in Werft
 * vorhanden und in der Vorlage genutzt; `planned` = noch nicht vorhanden – wird nur als geplant genannt (mit der
 * manuellen Übergangslösung), nie als fertige Funktion angeboten.
 */
export const CAPABILITY_KEYS = ['intake', 'forms', 'mail', 'rules', 'approvals', 'events', 'participation', 'budget', 'resources', 'goals', 'time', 'chains', 'baseline'] as const;
export type CapabilityKey = (typeof CAPABILITY_KEYS)[number];
const capabilitySchema = z.object({ key: z.enum(CAPABILITY_KEYS), state: z.enum(['available', 'planned']), note: z.string().max(240) });

/** Formular-Entwurf einer Vorlage – entsteht immer als Entwurf (nie öffentlich) */
export const blueprintFormSchema = z.object({ key, title: z.string().min(1).max(200), intro: z.string().max(4000).default(''), confirm: z.string().max(1000).default(''), area: key.optional(), fields: z.array(formFieldSchema).min(1).max(40), verifyEmail: z.boolean().optional() });
/** Regel einer Vorlage – entsteht immer pausiert; Listen/Bereiche über Schlüssel der Vorlage */
export const blueprintRuleSchema = z.object({ key, recipe: z.enum(RECIPE_KEYS), name: z.string().min(1).max(120), params: z.record(z.string(), z.unknown()).default({}), list: key.optional(), area: key.optional(), form: key.optional() });

/** ADR 0353: a row of a template run sheet */
const blueprintRunRowSchema = z.object({
  kind: z.enum(['item', 'section']).default('item'),
  title: z.string().min(1).max(200),
  minutes: z.number().int().min(0).max(1440).default(0),
  fixed: timeOfDay.optional(),
  who: z.string().max(120).default(''),
  place: z.string().max(200).default(''),
  cue: z.string().max(1000).default(''),
  extra: z.record(z.string().min(1).max(40), z.string().max(300)).default({}),
});

const contentSchema = {
  areas: z.array(z.object({ key, name: z.string().min(1).max(80), visibility: z.enum(['open', 'team']).default('open') })).default([]),
  lists: z.array(z.object({ key, name: z.string().min(1).max(80), area: key.optional(), sections: z.array(z.object({ key, name: z.string().min(1).max(80) })).max(12).optional() })).default([]),
  folders: z.array(z.object({ key, name: z.string().min(1).max(80), area: key.optional() })).default([]),
  tasks: z.array(blueprintTaskSchema).default([]),
  pages: z.array(blueprintPageSchema).default([]),
  /** Beziehungen; `origin: true` = `from` ist der Anlass („Entstanden aus“) */
  links: z.array(z.object({ from: ref, to: ref, origin: z.boolean().optional(), meaning: z.enum(['next', 'prep']).optional() })).default([]),
  forms: z.array(blueprintFormSchema).default([]),
  rules: z.array(blueprintRuleSchema).default([]),
  events: z.array(blueprintEventSchema).default([]),
  /** W6-Vorlagen (ADR 0087): Budgetpositionen ohne Betrag – geplant wird im Projekt */
  budget: z.array(z.object({ key, title: z.string().min(1).max(200), category: z.string().max(80).optional(), area: key.optional() })).default([]),
  /** Ressourcen (Räume, Material, Fahrzeuge) – gebucht wird im Projekt */
  resources: z.array(z.object({ key, name: z.string().min(1).max(200), kind: z.enum(['room', 'material', 'vehicle', 'other']), units: z.number().int().min(1).max(10000).default(1), bufferMinutes: z.number().int().min(0).max(1440).default(0), area: key.optional() })).default([]),
  /** Ziele mit Messkriterium (Werte trägt das Projekt ein) */
  goals: z.array(z.object({ key, title: z.string().min(1).max(300), criterion: z.string().max(1000).optional(), unit: z.string().max(40).optional(), area: key.optional() })).default([]),
  /** Risiken mit erster Einschätzung (1 niedrig · 2 mittel · 3 hoch) */
  risks: z.array(z.object({ key, title: z.string().min(1).max(300), cause: z.string().max(2000).optional(), event: z.string().max(2000).optional(), impact: z.string().max(2000).optional(), probability: z.number().int().min(1).max(3), severity: z.number().int().min(1).max(3), area: key.optional() })).default([]),
  /** Vorschlag für Freigabeverfahren (G10): Stufen mit Rollen der Vorlage – nichts startet automatisch */
  approvalSteps: z.array(z.object({ name: z.string().min(1).max(80), mode: z.enum(['all', 'any']), roles: z.array(key).max(10).default([]) })).max(5).default([]),
  /** 0.98 (ADR 0098): Gesprächsentwurf – neues Thema (Agenda/Frage) der anlegenden Person; nie kopierte Verläufe oder fremde Autoren */
  topics: z.array(z.object({ key, title: z.string().min(1).max(200), body: z.string().max(4000), area: key.optional(), decision: z.boolean().optional() })).max(10).default([]),
  /** ADR 0353: run sheets at an event – rows by duration (or fixed time), own columns; the day follows the event */
  runSheets: z.array(z.object({ key, title: z.string().min(1).max(200), event: key, start: timeOfDay.optional(), /** ADR 0354: day of a multi-day event – n days after its first day, or its last day */ dayOffset: z.number().int().min(0).max(60).default(0), fromEnd: z.boolean().default(false), area: key.optional(), columns: z.array(z.string().min(1).max(40)).max(8).default([]), rows: z.array(blueprintRunRowSchema).min(1).max(80) })).max(4).default([]),
  /** ADR 0353: material and rental lists (optionally at an event) – quantities are a starting point */
  materialLists: z.array(z.object({ key, title: z.string().min(1).max(200), event: key.optional(), area: key.optional(), rows: z.array(z.object({ name: z.string().min(1).max(200), qty: z.number().int().min(0).max(100_000).default(1), group: z.string().max(60).default(''), supplier: z.string().max(120).default(''), note: z.string().max(500).default('') })).min(1).max(120) })).max(4).default([]),
  /** ADR 0353: guest list settings of an event – name of the choice, options, own details, tables */
  /** ADR 0357: plans (seating, room, site) – a starting layout, optionally at an event */
  floorPlans: z.array(z.object({ key, title: z.string().min(1).max(200), preset: z.enum(PLAN_PRESETS).default('empty'), event: key.optional(), area: key.optional(), notes: z.string().max(2000).default('') })).max(4).default([]),
  guestLists: z.array(z.object({ event: key, choiceLabel: z.string().min(1).max(40).default('Menü'), options: z.array(z.string().min(1).max(40)).max(12).default([]), fields: z.array(z.object({ name: z.string().min(1).max(40), kind: z.enum(['check', 'text']) })).max(6).default([]), tables: z.array(z.object({ name: z.string().min(1).max(60), seats: z.number().int().min(1).max(40), shape: z.enum(['round', 'long']).default('round'), note: z.string().max(200).default('') })).max(40).default([]) })).max(4).default([]),
};

/** 0.98: Filter einer Vorlagen-Ansicht – wie gespeicherte Ansichten, aber Label/Feld über Schlüssel der Vorlage (`feld:wert`) */
export const blueprintViewFiltersSchema = viewFiltersSchema
  .omit({ status: true, label: true, field: true, q: true })
  .extend({ label: key.optional(), field: z.string().regex(/^[a-z][a-z0-9-]{0,40}:[A-Za-z0-9_@.-]{1,100}$/).optional() })
  .strict();
export type BlueprintViewFilters = z.infer<typeof blueprintViewFiltersSchema>;

/** G13 Arbeitsbaustein: wählbarer Zusatz (beim Anlegen oder später „Baustein ergänzen“) */
export const blueprintModuleSchema = z.object({
  key,
  name: z.string().min(1).max(80),
  summary: z.string().max(300),
  /** beim Anlegen vorausgewählt */
  defaultOn: z.boolean().default(false),
  /** benötigte, noch fehlende Fähigkeiten (G-Codes) – dann als manuelle Brücke beschrieben, nie vorgetäuscht */
  bridge: z.string().max(300).optional(),
  /** Werkzeuge, die der Baustein zuschaltet (in der Vorschau genannt) */
  tools: z.array(z.enum(PROJECT_TOOLS)).default([]),
  /** nur für Projekte aus diesen Fassungen der Vorlage anbieten (z. B. Nachrüsten älterer Projekte) */
  onlyFor: z.array(z.number().int().positive()).optional(),
  /**
   * ADR 0338: may be added again and again after the project exists (episode, construction phase, shooting day). Not offered
   * at installation; each run carries its own label and its own key dates (`instanceAnchors`).
   */
  repeatable: z.boolean().default(false),
  /** what one run is called, e.g. „Folge“ – the label suggestion becomes „Folge 2“ */
  unit: z.string().min(1).max(40).optional(),
  /** key dates created anew for every run („Abgabe der Folge · Folge 2“); tasks of the module may refer to them */
  instanceAnchors: z.array(z.object({ key, name: z.string().min(1).max(60), hint: z.string().max(160).optional() })).max(3).default([]),
  ...contentSchema,
});
export type BlueprintModule = z.infer<typeof blueprintModuleSchema>;

export const blueprintSchema = z.object({
  /** Bundled default photo, saved as the new project's own appearance on installation. */
  coverUrl: z.string().max(160).refine(isProjectPhotoUrl).optional(),
  key: z.string().regex(BLUEPRINT_KEY),
  contentVersion: z.number().int().positive(),
  schemaVersion: z.literal(1),
  name: z.string().min(1).max(80),
  category: z.enum(BLUEPRINT_CATEGORIES),
  /** ADR 0337: industries the template is made for (empty = general) */
  industries: z.array(z.enum(BLUEPRINT_INDUSTRIES)).max(4).default([]),
  summary: z.string().max(300),
  /** Perspektive der arbeitenden Person und Ergebnis */
  forWhom: z.string().max(200),
  result: z.string().max(200),
  keywords: z.array(z.string()).default([]),
  purpose: z.string().max(280),
  /** ADR 0345: fixed data notice in the project (e.g. „Keine Patientendaten hier“) */
  dataNotice: z.string().max(200).optional(),
  /** ADR 0350: the project has a place – its name (Baustelle, Objekt, Location …); the address is asked in the project */
  site: z.string().min(1).max(40).optional(),
  tools: z.array(z.enum(PROJECT_TOOLS)).default([]),
  home: z.enum(['tasks', ...PROJECT_TOOLS]).default('tasks'),
  rights: z.enum(RIGHTS_PROFILES),
  rightsText: z.string().max(400),
  firstStep: z.string().max(160),
  /** Ablauf in Stationen („Briefing → Entwurf → …“) */
  flow: z.array(z.string().max(60)).max(10),
  roles: z.array(z.object({ key, name: z.string().min(1).max(60), hint: z.string().max(160).optional() })).default([]),
  anchors: z.array(z.object({ key, name: z.string().min(1).max(60), hint: z.string().max(160).optional() })).default([]),
  statuses: z.array(z.object({ name: z.string().min(1).max(40), category: z.enum(STATUS_CATEGORIES) })).optional(),
  /** 0.98 (ADR 0098): Labels, eigene Felder (ohne „Person“ – keine echten Personen) und geteilte Ansichten der Tabelle */
  labels: z.array(z.object({ key, name: z.string().min(1).max(40), color: colorValueSchema })).max(30).default([]),
  fields: z.array(z.object({ key, name: z.string().min(1).max(40), kind: z.enum(FIELD_KINDS).exclude(['person']), options: z.array(fieldOptionSchema).max(30).optional() })).max(20).default([]),
  views: z.array(z.object({ key, name: z.string().min(1).max(60), filters: blueprintViewFiltersSchema })).max(10).default([]),
  ...contentSchema,
  pins: z.array(z.object({ kind: z.literal('page'), key })).default([]),
  modules: z.array(blueprintModuleSchema).default([]),
  capabilities: z.array(capabilitySchema).default([]),
  /** Änderungsnotiz der aktuellen Fassung (für Projekte aus älteren Fassungen) */
  changes: z.string().max(400).optional(),
  /** ehrliche Grenzen: was (noch) manuell bleibt */
  manual: z.array(z.string().max(240)).default([]),
  acceptance: z.string().max(400),
  /**
   * ADR 0171 (W5): durchgängiger Arbeitsweg – je Schritt, welches Werkzeug ihn trägt, was entsteht und was bewusst getrennt
   * bleibt; `manual` = hier bleibt Abstimmung von Hand nötig. Nur Text, legt nichts an.
   */
  workpath: z
    .array(z.object({ title: z.string().min(1).max(80), tool: z.enum(['tasks', ...PROJECT_TOOLS]), creates: z.string().max(240), separate: z.string().max(240).optional(), manual: z.boolean().optional() }))
    .max(10)
    .default([]),
});
export type Blueprint = z.infer<typeof blueprintSchema>;

export interface BlueprintSummaryDto {
  coverUrl?: string;
  key: string;
  name: string;
  category: BlueprintCategory;
  industries: BlueprintIndustry[];
  summary: string;
  forWhom: string;
  keywords: string[];
  tools: string[];
  rights: RightsProfile;
  tasks: number;
  contentVersion: number;
  /** Katalog-Modal (0.97.0): weitere Zähler für Kachel und Detail */
  pages: number;
  events: number;
  /** empfohlen zum Start (die zwölf ersten des Entwicklerberichts) */
  recommended: boolean;
  /** Bausteine, die noch nicht verfügbar sind (nur als „geplant“ genannt) */
  planned: number;
  /** zuletzt von mir verwendet (ISO-Zeitpunkt) oder null */
  lastUsedAt: string | null;
}

export type BlueprintDto = Blueprint;

export const blueprintSetupSchema = z.object({
  name: nameSchema,
  color: colorSchema.nullable().optional(),
  /** Stichtage (Schlüssel → Tag); fehlende bleiben als Plan erhalten */
  anchors: z.record(z.string(), daySchema.nullable()).default({}),
  /** Fachrollen (Schlüssel → Person im Workspace); fehlende bleiben sichtbar offen */
  roles: z.record(z.string(), z.string().min(1).max(100).nullable()).default({}),
  /** ADR 0103: Fachrolle → Team der Arbeitsgruppe (statt einer Person); Teammitglieder werden zuständig, nicht berechtigt */
  roleTeams: z.record(z.string(), z.string().uuid().nullable()).default({}),
  modules: z.array(z.string()).max(20).default([]),
});
export const planBlueprintInput = blueprintSetupSchema.extend({ name: nameSchema.optional().default('Vorschau') });
export const installBlueprintInput = blueprintSetupSchema.extend({ opId: opIdSchema });
export type InstallBlueprintInput = z.infer<typeof installBlueprintInput>;

/** Vorschau ohne Schreibwirkung: was entsteht, was nicht, welche Termine, welche Personen kommen ins Projekt */
export interface BlueprintPlanDto {
  counts: { tasks: number; subtasks: number; checklist: number; pages: number; folders: number; areas: number; lists: number; links: number; milestones: number; forms: number; rules: number; events: number; budget: number; resources: number; goals: number; risks: number; sections: number; labels: number; fields: number; views: number; topics: number; runSheets?: number; materialLists?: number; guestLists?: number; floorPlans?: number };
  dated: { title: string; date: string; anchor: string; milestone: boolean }[];
  /** Termine ohne gesetzten Stichtag – bleiben als Plan erhalten */
  planned: number;
  /** Termine vor heute – ohne Datum angelegt (keine Fristen in der Vergangenheit) */
  past: { title: string; date: string }[];
  /** durch Rollenzuordnung neue Projektmitglieder (Rechte: Mitglied) */
  members: { userId: string; name: string; roles: string[] }[];
  openRoles: string[];
  /** F03: Werkzeuge, die das Projekt bekommt (Grundpaket + gewählte Bausteine) */
  tools: string[];
  notCreated: string[];
}

/* ---------- im Projekt: Stichtage, Rollen, Bausteine ---------- */

export interface ProjectAnchorDto {
  key: string;
  name: string;
  date: string | null;
  archived?: boolean;
}
export interface ProjectRoleDto {
  key: string;
  name: string;
  userId: string | null;
  archived?: boolean;
  /** ADR 0103: stattdessen ein Team */
  teamId?: string | null;
}
export interface ProjectPlanDto {
  /** `latestVersion` > `contentVersion`: neuere Fassung im Katalog (Projekt bleibt unverändert; Bausteine ergänzbar) */
  blueprint: { key: string; name: string; contentVersion: number; latestVersion: number; changes: string | null } | null;
  anchors: ProjectAnchorDto[];
  roles: ProjectRoleDto[];
  /** Bausteine der Vorlage: installiert oder noch ergänzbar */
  modules: { key: string; name: string; summary: string; installed: boolean; bridge: string | null; tools: string[]; forms: number; rules: number; events: number }[];
  firstStep: string | null;
  /** F03: Werkzeuge installierter Bausteine, die im Projekt fehlen – Reparatur nur auf Wunsch */
  missingTools: string[];
  /**
   * Nachprüfung 0.111 (ADR 0121): Einrichtung als gezielte nächste Schritte – nur für die Leitung, nur aus dem Plan.
   * Erledigte Schritte bleiben als „erledigt“ sichtbar; ohne offene Schritte verschwindet die Karte.
   */
  setup?: SetupStepDto[];
  /** ADR 0171: Arbeitsweg der installierten Fassung (leer bei älteren Fassungen oder ohne Vorlage) */
  workpath: { title: string; tool: string; creates: string; separate?: string; manual?: boolean }[];
  version: number;
}

export interface SetupStepDto {
  kind: 'anchor' | 'role' | 'tools' | 'form' | 'rule';
  /** Stichtag-/Rollenschlüssel, Formular- oder Regel-ID */
  key: string;
  label: string;
  done: boolean;
}

export const setAnchorInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().positive(), date: daySchema.nullable() });
/** Vorschau beim Verschieben eines Stichtags */
export interface AnchorShiftDto {
  changes: { taskId: string; title: string; from: string | null; to: string | null; field: 'due' | 'start' }[];
  /** von Hand gesetzte Termine – bleiben unverändert */
  fixed: { taskId: string; title: string; date: string | null; field: 'due' | 'start' }[];
  past: { taskId: string; title: string; date: string }[];
  /** ADR 0074: Termine aus Vorlagen-Regeln – wandern mit; von Hand verschobene und abgesagte bleiben */
  events?: { eventId: string; title: string; from: string | null; to: string | null }[];
  eventsFixed?: { eventId: string; title: string; date: string | null }[];
}
export const setRoleInput = z
  .object({ opId: opIdSchema, expectedVersion: z.number().int().positive(), userId: z.string().min(1).max(100).nullable(), teamId: z.string().uuid().nullable().optional() })
  .refine((x) => !(x.userId && x.teamId), 'Person oder Team – nicht beides');
export const addModuleInput = z.object({ opId: opIdSchema });

export interface InstalledBlueprintResultDto {
  project: ProjectDto;
}
