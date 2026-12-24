import { z } from 'zod';
import type { NotificationDto } from './collab.js';
import { opIdSchema, uuidSchema } from './common.js';
import type { TaskDto } from './projects.js';

/* ---------- Mein Tag (Paket P7) ---------- */

export interface MyDayProjectDto {
  id: string;
  name: string;
  /** P25: Kürzel für Aufgaben-Schlüssel */
  key: string;
  color: string | null;
  /** Cursor des Projektstroms zum Lesezeitpunkt – für das Live-Abo */
  cursor: number;
}

export interface MyTaskDto extends TaskDto {
  /** persönlich „für heute vorgemerkt“ */
  pinned: boolean;
  /** Briefing AF16: vorgemerkt ab diesem Tag (z. B. morgen); null = sofort */
  pinnedFor?: string | null;
  /** Briefing AF16: Reihenfolge im Tagesfokus (kleiner = weiter oben) */
  pinRank?: number | null;
  pinnedAt?: string | null;
  /** Name der Liste, wenn das Projekt mehrere hat */
  listName: string | null;
  /** Unteraufgabe: Titel der übergeordneten Aufgabe (P8) */
  parentTitle?: string | null;
}

export interface MyDayDto {
  projects: MyDayProjectDto[];
  /** offene Aufgaben: mir zugewiesen oder von mir vorgemerkt */
  items: MyTaskDto[];
  /** heute (Zeitzone der Anfrage) von mir oder an meinen Aufgaben erledigt */
  doneToday: MyTaskDto[];
  /** ungelesene Erwähnungen */
  mentions: NotificationDto[];
}

export const myDayInput = z.object({
  opId: opIdSchema,
  on: z.boolean(),
  /** Briefing AF16: „für morgen vormerken“ – Kalendertag der Person */
  forDay: z.iso.date().nullable().optional(),
});
export const myDayOrderInput = z.object({ opId: opIdSchema, taskIds: z.array(uuidSchema).max(200) });

/* ---------- Suche / Befehlspalette (Paket P7) ---------- */

export interface SearchResultDto {
  approvals?: { id: string; title: string; projectId: string; state: string; versionNumber: number | null; createdAt: string }[];
  comments?: { id: string; title: string; taskId: string; taskTitle: string; projectId: string }[];
  decisions?: { id: string; title: string; projectId: string }[];
  /** 0.315: Abstimmungen (Titel oder Beschreibung) */
  polls?: { id: string; title: string; projectId: string; projectName: string; closed: boolean }[];
  journal?: { id: string; title: string; projectId: string; projectName: string }[];
  events?: { id: string; title: string; projectId: string; projectName: string }[];
  contacts?: { id: string; title: string; projectId: string; projectName: string }[];
  projects: { id: string; name: string; color: string | null; archived: boolean }[];
  /** P25: `key` = Aufgaben-Schlüssel (KURS-42); ein genauer Schlüssel steht vorn */
  tasks: { id: string; key: string; title: string; projectId: string; projectName: string; completed: boolean }[];
  /** Dateien der Projektablage (P11) – nur aus Projekten, in denen die Ablage zugeschaltet ist */
  files: { id: string; name: string; projectId: string; projectName: string; folderId: string | null }[];
  /** Seiten (P12) – Titel oder Inhalt, nur aus Projekten mit zugeschalteten Notizen; `excerpt` bei Treffer im Text */
  pages: { id: string; title: string; projectId: string; projectName: string; excerpt: string | null }[];
  /** Themen der Gespräche (P13) – Titel oder Eröffnungstext, nur mit zugeschalteten Gesprächen */
  topics: { id: string; title: string; projectId: string; projectName: string; resolved: boolean }[];
}

/* ---------- Briefing „Arbeitsfreude“ AF08/AF10: Hinweise je Person ---------- */

export interface HintsDto {
  /** Produkttipps an (situative Vorschläge und Einführungen); technische Fehler sind nie abschaltbar */
  tips: boolean;
  /** je Hinweis-Schlüssel: erledigt, abgelehnt oder diese Art ausgeschaltet */
  states: Record<string, 'done' | 'dismissed' | 'off'>;
}
export const setHintInput = z.object({
  opId: opIdSchema,
  key: z.string().min(1).max(200).regex(/^[A-Za-z0-9_.:-]+$/),
  state: z.enum(['done', 'dismissed', 'off']).nullable(),
});

/** Briefing „Arbeitsfreude“ AF14: zuletzt selbst geöffnete Inhalte („Weiterarbeiten“) */
export const RECENT_KINDS = ['task', 'page', 'file', 'topic'] as const;
export type RecentKind = (typeof RECENT_KINDS)[number];
export interface RecentItemDto {
  kind: RecentKind;
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  /** zuletzt genutzter Bereich (z. B. `kommentare` bei Aufgaben) */
  context: string | null;
  usedAt: string;
}
export const touchRecentInput = z.object({
  opId: opIdSchema,
  kind: z.enum(RECENT_KINDS),
  id: uuidSchema,
  context: z
    .string()
    .regex(/^[a-z-]{1,40}$/)
    .nullable()
    .optional(),
});

/* ---------- 0.156 (ADR 0158): Mein Tag – persönliche Bausteine ---------- */

/** Bausteine von Mein Tag; Standard: Fokus, heutige Agenda, Wartet auf mich (nur gefüllte erscheinen) */
export const MY_DAY_BLOCKS = ['focus', 'agenda', 'waiting', 'recent', 'done'] as const;
export type MyDayBlock = (typeof MY_DAY_BLOCKS)[number];
export const myDayPrefsSchema = z.object({
  blocks: z.array(z.object({ key: z.enum(MY_DAY_BLOCKS), on: z.boolean() })).max(MY_DAY_BLOCKS.length),
  compact: z.boolean(),
  /** ausgefilterte Projekte – die Oberfläche nennt sie, damit Fehlendes nicht wie „erledigt“ aussieht */
  hiddenProjects: z.array(uuidSchema).max(200),
  /** 0.205.0 (ADR 0212): Gruppierung der Aufgaben – nach Datum (Standard) oder nach Projekt */
  groupBy: z.enum(['date', 'project']).optional(),
  /** 0.205.0 (ADR 0212): „Jetzt dran“ – eine Aufgabe als gerade in Arbeit markiert, gilt nur für diesen Tag */
  current: z.object({ taskId: uuidSchema, projectId: uuidSchema, day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).nullable().optional(),
});
export type MyDayPrefs = z.infer<typeof myDayPrefsSchema>;
export const DEFAULT_MY_DAY_PREFS: MyDayPrefs = {
  blocks: [
    { key: 'focus', on: true },
    { key: 'agenda', on: true },
    { key: 'waiting', on: true },
    { key: 'recent', on: false },
    { key: 'done', on: false },
  ],
  compact: false,
  hiddenProjects: [],
};
/** Fehlende Bausteine hinten (mit Standardwert) ergänzen, doppelte entfernen */
export function normalizeMyDayPrefs(p: Partial<MyDayPrefs> | null | undefined): MyDayPrefs {
  const seen = new Set<string>();
  const blocks = (p?.blocks ?? []).filter((b) => (MY_DAY_BLOCKS as readonly string[]).includes(b.key) && !seen.has(b.key) && seen.add(b.key));
  for (const d of DEFAULT_MY_DAY_PREFS.blocks) if (!seen.has(d.key)) blocks.push({ ...d });
  return { blocks, compact: !!p?.compact, hiddenProjects: [...new Set(p?.hiddenProjects ?? [])], groupBy: p?.groupBy === 'project' ? 'project' : 'date', current: p?.current ?? null };
}
export const myDayPrefsInput = z.object({ opId: opIdSchema, prefs: myDayPrefsSchema });

/** Heute eingeplant: eigene Termine (verantwortlich/beteiligt) und Einsätze – kein Aufgaben-Haken */
export interface MyDayAgendaItemDto {
  kind: 'event' | 'shift';
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  allDay: boolean;
  /** Ortszeit der Person */
  startTime: string | null;
  endTime: string | null;
  location: string | null;
  /** ADR 0231: nur bei Terminen */
  onlineUrl?: string | null;
  /** Funktion beim Termin oder „Einsatz“ */
  role: string | null;
}

/** Wartet auf mich: Abnahmen und Entscheidungen, die ich treffen soll */
export interface MyDayWaitingDto {
  kind: 'approval' | 'decision';
  id: string;
  projectId: string;
  projectName: string;
  title: string;
  /** Abnahme: abzunehmender Inhalt */
  target: { kind: string; id: string; folderId: string | null } | null;
  due: string | null;
}

export interface MyDayBlocksDto {
  prefs: MyDayPrefs;
  /** R156-06: Projekte mit Einträgen in Agenda/Wartet – mit Cursor für den Live-Abgleich */
  projects: { id: string; cursor: number }[];
  agenda: MyDayAgendaItemDto[];
  waiting: MyDayWaitingDto[];
  recent: RecentItemDto[];
}
