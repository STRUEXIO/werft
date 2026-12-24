import { z } from 'zod';
import { uuidSchema } from './common.js';
import { isProjectPhotoUrl } from './projectPhotos.js';

/*
 * ADR 0332: Lobby-Widgets. Je Person und Arbeitsgruppe eine eigene Anordnung; die Verwaltung der Arbeitsgruppe kann
 * eine Vorgabe setzen. Ohne beides bleibt die Lobby wie bisher (keine Widgets, Begrüßung ohne KI).
 */
export const LOBBY_WIDGET_KINDS = ['tasks', 'events', 'clock', 'drop', 'news', 'waiting', 'ask', 'note', 'health', 'quick'] as const;
export type LobbyWidgetKind = (typeof LOBBY_WIDGET_KINDS)[number];
export const LOBBY_ZONES = ['above', 'below'] as const;
export const LOBBY_WIDTHS = ['third', 'half', 'full'] as const;
export const LOBBY_TASK_WHO = ['me', 'all'] as const;
export const LOBBY_TASK_WHEN = ['overdue', 'today', 'week', 'open'] as const;
export const LOBBY_MAX_WIDGETS = 12;

const title = z.string().trim().max(60).optional();
/** nur Bilder aus der Fotobibliothek – keine eigenen Uploads in der Anordnung */
const image = z.string().max(200).refine(isProjectPhotoUrl, { message: 'Nur Bilder aus der Fotobibliothek.' }).nullable().optional();
/** ADR 0333: Darstellung – Karte mit Bildkopf (wie Projekte) oder vollflächiges Bild mit weißem Inhalt */
export const LOBBY_STYLES = ['card', 'cover'] as const;
const base = { id: uuidSchema, zone: z.enum(LOBBY_ZONES), width: z.enum(LOBBY_WIDTHS), title, image, style: z.enum(LOBBY_STYLES).optional() };

export const lobbyWidgetSchema = z.discriminatedUnion('kind', [
  z.object({ ...base, kind: z.literal('tasks'), who: z.enum(LOBBY_TASK_WHO), when: z.enum(LOBBY_TASK_WHEN), projectId: uuidSchema.nullable().optional(), limit: z.number().int().min(3).max(20) }).strict(),
  z.object({ ...base, kind: z.literal('events'), days: z.union([z.literal(7), z.literal(14), z.literal(30), z.literal(60)]), month: z.boolean() }).strict(),
  z.object({ ...base, kind: z.literal('clock'), zone2: z.string().trim().max(60).nullable().optional() }).strict(),
  z.object({ ...base, kind: z.literal('drop') }).strict(),
  /* Stufe 2 (ADR 0333) */
  z.object({ ...base, kind: z.literal('news'), days: z.union([z.literal(1), z.literal(3), z.literal(7), z.literal(14)]) }).strict(),
  z.object({ ...base, kind: z.literal('waiting') }).strict(),
  z.object({ ...base, kind: z.literal('ask') }).strict(),
  /** persönlich: Text steht in der eigenen Anordnung; gemeinsam: ein Zettel je Arbeitsgruppe (`lobby_note`) */
  z.object({ ...base, kind: z.literal('note'), shared: z.boolean(), text: z.string().max(2000).optional() }).strict(),
  z.object({ ...base, kind: z.literal('health'), onlyAttention: z.boolean() }).strict(),
  z.object({ ...base, kind: z.literal('quick'), projectId: uuidSchema.nullable().optional() }).strict(),
]);
export type LobbyWidget = z.infer<typeof lobbyWidgetSchema>;

export const lobbyLayoutSchema = z
  .object({
    widgets: z.array(lobbyWidgetSchema).max(LOBBY_MAX_WIDGETS),
    /** Begrüßung von der KI formulieren lassen (nur wenn KI hier erlaubt ist) */
    aiGreeting: z.boolean(),
  })
  .strict();
export type LobbyLayout = z.infer<typeof lobbyLayoutSchema>;
export const lobbyLayoutInput = /* @__PURE__ */ (() => z.object({ layout: lobbyLayoutSchema }).strict())();

export interface LobbyLayoutDto {
  layout: LobbyLayout;
  /** woher die Anordnung stammt */
  source: 'own' | 'workspace' | 'none';
  /** Verwaltung der Arbeitsgruppe darf die Vorgabe setzen */
  canSetDefault: boolean;
  hasDefault: boolean;
  /** KI ist hier nutzbar (Schnittstelle, Richtlinie, kein Gast) */
  ai: boolean;
}

export interface LobbyGreetingDto {
  text: string;
  ai: boolean;
}

export const lobbyTasksQuery = z.object({
  who: z.enum(LOBBY_TASK_WHO).default('me'),
  when: z.enum(LOBBY_TASK_WHEN).default('week'),
  project: uuidSchema.optional(),
  limit: z.coerce.number().int().min(3).max(20).default(8),
});
export interface LobbyTaskDto {
  id: string;
  title: string;
  taskKey: string | null;
  projectId: string;
  projectName: string;
  due: string | null;
  milestone: boolean;
  /** darf abhaken (Bearbeitungsrecht) */
  canComplete: boolean;
}
export interface LobbyTasksDto {
  items: LobbyTaskDto[];
  more: boolean;
}

export const lobbyEventsQuery = z.object({ days: z.coerce.number().int().min(1).max(60).default(14), project: uuidSchema.optional() });
export interface LobbyEventDto {
  kind: 'event' | 'milestone';
  id: string;
  title: string;
  projectId: string;
  projectName: string;
  day: string;
  end: string | null;
  /** Uhrzeit HH:MM bei Terminen mit Zeit */
  time: string | null;
  /** Aufgabenkennung bei Meilensteinen */
  taskKey: string | null;
}
export interface LobbyEventsDto {
  items: LobbyEventDto[];
  today: string;
}

export const lobbyDropSuggestInput = z.object({ names: z.array(z.string().trim().min(1).max(200)).min(1).max(20) }).strict();
export interface LobbyDropSuggestDto {
  projectId: string | null;
  reason: string | null;
  model: string;
}

/* ---------- Stufe 2 (ADR 0333) ---------- */

export interface LobbyWaitingDto {
  items: {
    kind: 'decision' | 'poll' | 'approval';
    id: string;
    title: string;
    projectId: string;
    projectName: string;
    due: string | null;
    /** Ziel für den Link (wie Suchtreffer) */
    hit: import('./search.js').SearchContentHit;
  }[];
}

export const lobbyNewsSummaryInput = z.object({ days: z.number().int().min(1).max(14) }).strict();
export interface LobbyNewsSummaryDto {
  text: string;
  count: number;
  model: string;
}

export const lobbyNoteInput = z.object({ text: z.string().max(4000), expectedVersion: z.number().int().min(0) }).strict();
export interface LobbyNoteDto {
  text: string;
  version: number;
  updatedBy: string | null;
  updatedAt: string | null;
  canEdit: boolean;
}

/* ---------- ADR 0334: Widgets in der Projektübersicht ---------- */

/** Bestehende Bereiche der Übersicht als Widgets („state“ = Kennzahlen, „status“ = Projektstand mit Notiz und Bild) */
export const OVERVIEW_BLOCK_KINDS = ['steps', 'pinned', 'status', 'state', 'signals', 'statistics', 'journal', 'upcoming', 'activity'] as const;
/** ADR 0335: Widgets aus den Werkzeugen des Projekts (Stufe 2) */
export const OVERVIEW_TOOL_KINDS = ['file', 'files', 'links', 'team', 'contacts', 'shifts', 'intake', 'budget', 'goals', 'polls', 'time'] as const;
/** Welches Werkzeug ein Widget braucht (ohne Eintrag: keins) */
export const OVERVIEW_KIND_TOOL: Partial<Record<(typeof OVERVIEW_TOOL_KINDS)[number], 'files' | 'people' | 'resources' | 'intake' | 'budget' | 'goals' | 'polls' | 'time'>> = {
  file: 'files', files: 'files', links: 'files', contacts: 'people', shifts: 'resources', intake: 'intake', budget: 'budget', goals: 'goals', polls: 'polls', time: 'time',
};
export const OVERVIEW_INTAKE_FILTERS = ['new', 'open', 'mine', 'all'] as const;
export const OVERVIEW_GOALS_SHOW = ['both', 'goals', 'risks'] as const;
export const OVERVIEW_MAX_CONTACTS = 12;
export const OVERVIEW_WIDGET_KINDS = [...OVERVIEW_BLOCK_KINDS, 'tasks', 'events', 'waiting', 'news', 'quick', 'drop', 'ask', 'clock', 'text', ...OVERVIEW_TOOL_KINDS] as const;
export type OverviewWidgetKind = (typeof OVERVIEW_WIDGET_KINDS)[number];
export const OVERVIEW_MAX_WIDGETS = 30;
const ob = { id: uuidSchema, width: z.enum(LOBBY_WIDTHS), title, image, style: z.enum(LOBBY_STYLES).optional() };
export const overviewWidgetSchema = z.discriminatedUnion('kind', [
  z.object({ ...ob, kind: z.enum(OVERVIEW_BLOCK_KINDS) }).strict(),
  z.object({ ...ob, kind: z.literal('tasks'), who: z.enum(LOBBY_TASK_WHO), when: z.enum(LOBBY_TASK_WHEN), limit: z.number().int().min(3).max(20) }).strict(),
  z.object({ ...ob, kind: z.literal('events'), days: z.union([z.literal(7), z.literal(14), z.literal(30), z.literal(60)]), month: z.boolean() }).strict(),
  z.object({ ...ob, kind: z.literal('waiting') }).strict(),
  z.object({ ...ob, kind: z.literal('news'), days: z.union([z.literal(1), z.literal(3), z.literal(7), z.literal(14)]) }).strict(),
  z.object({ ...ob, kind: z.literal('quick') }).strict(),
  z.object({ ...ob, kind: z.literal('drop') }).strict(),
  z.object({ ...ob, kind: z.literal('ask') }).strict(),
  z.object({ ...ob, kind: z.literal('clock'), zone2: z.string().trim().max(60).nullable().optional() }).strict(),
  /** Hinweistext der Projektleitung für alle (z. B. Ansprechpartner, Regeln) */
  z.object({ ...ob, kind: z.literal('text'), text: z.string().max(4000) }).strict(),
  /** ADR 0335: eine Datei eingebettet (null = noch nicht gewählt) */
  z.object({ ...ob, kind: z.literal('file'), fileId: uuidSchema.nullable() }).strict(),
  /** Dateiliste eines Ordners (null = oberste Ebene) oder die neuesten des Projekts */
  z.object({ ...ob, kind: z.literal('files'), folderId: uuidSchema.nullable(), sort: z.enum(['updated', 'name']), limit: z.number().int().min(3).max(20) }).strict(),
  z.object({ ...ob, kind: z.literal('links'), limit: z.number().int().min(3).max(20) }).strict(),
  z.object({ ...ob, kind: z.literal('team') }).strict(),
  /** leer = die ersten nach Name */
  z.object({ ...ob, kind: z.literal('contacts'), contactIds: z.array(uuidSchema).max(OVERVIEW_MAX_CONTACTS) }).strict(),
  z.object({ ...ob, kind: z.literal('shifts'), days: z.union([z.literal(7), z.literal(14), z.literal(30), z.literal(60)]), mine: z.boolean() }).strict(),
  z.object({ ...ob, kind: z.literal('intake'), filter: z.enum(OVERVIEW_INTAKE_FILTERS), limit: z.number().int().min(3).max(20) }).strict(),
  z.object({ ...ob, kind: z.literal('budget') }).strict(),
  z.object({ ...ob, kind: z.literal('goals'), show: z.enum(OVERVIEW_GOALS_SHOW) }).strict(),
  z.object({ ...ob, kind: z.literal('polls') }).strict(),
  z.object({ ...ob, kind: z.literal('time'), period: z.enum(['week', 'month']) }).strict(),
]);
type Block = { id: string; width: (typeof LOBBY_WIDTHS)[number]; title?: string; image?: string | null; style?: (typeof LOBBY_STYLES)[number] };
export type OverviewWidget =
  | (Block & { kind: (typeof OVERVIEW_BLOCK_KINDS)[number] })
  | (Block & { kind: 'tasks'; who: (typeof LOBBY_TASK_WHO)[number]; when: (typeof LOBBY_TASK_WHEN)[number]; limit: number })
  | (Block & { kind: 'events'; days: 7 | 14 | 30 | 60; month: boolean })
  | (Block & { kind: 'waiting' | 'quick' | 'drop' | 'ask' })
  | (Block & { kind: 'news'; days: 1 | 3 | 7 | 14 })
  | (Block & { kind: 'clock'; zone2?: string | null })
  | (Block & { kind: 'text'; text: string })
  | (Block & { kind: 'file'; fileId: string | null })
  | (Block & { kind: 'files'; folderId: string | null; sort: 'updated' | 'name'; limit: number })
  | (Block & { kind: 'links'; limit: number })
  | (Block & { kind: 'team' | 'budget' | 'polls' })
  | (Block & { kind: 'contacts'; contactIds: string[] })
  | (Block & { kind: 'shifts'; days: 7 | 14 | 30 | 60; mine: boolean })
  | (Block & { kind: 'intake'; filter: (typeof OVERVIEW_INTAKE_FILTERS)[number]; limit: number })
  | (Block & { kind: 'goals'; show: (typeof OVERVIEW_GOALS_SHOW)[number] })
  | (Block & { kind: 'time'; period: 'week' | 'month' });
