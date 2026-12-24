import { boolean, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { GuestAccess, GuestChoice, ProjectRole, ProjectTool, ScopeTool } from '@werft/domain';
import type { PlanModule, PlanStep } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { bytea, positionText, ts } from '../../platform/db/types.js';
import { workspace, invitation } from '../workspaces/schema.js';

/**
 * Projektkonfiguration: welche Werkzeuge und Strukturen vorhanden sind. Getrennt von persönlichen
 * Ansichtspräferenzen und von Berechtigungen (ADR 0006). Leer = schlichter Start.
 */
export interface ProjectSettings {
  /** F12 (ADR 0288): customer, cost centre and billable flag for the time evaluation across projects */
  billing?: { customer: string | null; costCenter: string | null; billable: boolean; quotaHours?: number | null; quotaAlert?: number; quotaNotified?: { month: string; level: 'alert' | 'over' } | null } | null;
  /** zugeschaltete Werkzeuge über die Aufgaben hinaus (P9: 'overview'; weitere in Stufe 2) */
  tools?: string[];
  /** ADR 0326: AI journal – day or week summaries; `by` = lead who switched it on (acts for links) */
  aiJournal?: { mode: 'off' | 'daily' | 'weekly'; by: string } | null;
  /** Startseite des Projekts; Standard: Aufgabenliste (Regel R3) */
  home?: 'tasks' | ProjectTool;
  /** Auftrag Projektinsel W07: Reihenfolge der Werkzeugleiste inkl. 'tasks'; fehlt = bisher sichtbare Reihenfolge */
  order?: string[];
  generalAreaPosition?: string | null;
  generalAreaHidden?: boolean;
  /** W10: Notfallsperre externer Zugriffe (Gäste, Freigabelinks, Gast-Einladungen) – wirkt beim Zugriffsentscheid */
  externalLock?: { by: string | null; at: string; reason: string } | null;
  /** W03/W04: Darstellungsvorgabe für Liste und Board */
  display?: { list: { density: 'compact' | 'comfortable'; wrap: boolean; props: string[] }; board: { mode: 'compact' | 'normal' | 'visual'; props: string[] } } | null;
  /** Audit F07: kurzer Zweck (Übersicht) */
  purpose?: string | null;
  /** ADR 0345: data notice shown in the project */
  dataNotice?: string | null;
  /** ADR 0350: place of the project */
  site?: { label: string; address: string; note: string } | null;
  /** 0.155 (ADR 0157): Karten der Übersicht (fehlt/null = Vorauswahl aus den Werkzeugen) */
  overviewCards?: string[] | null;
  overviewBlocks?: string[] | null;
  /** ADR 0334: Widgets der Übersicht */
  overviewWidgets?: import('@werft/contracts').OverviewWidget[] | null;
  /** Projektstatus auf der Übersicht (P9) */
  /** 0.322: `image` = Foto der Bibliothek (URL) oder `upload:<tag>` (Bytes in project_status_image) */
  health?: { kind: 'on_track' | 'at_risk' | 'critical'; note: string | null; by: string | null; at: string; image?: string | null; imageFocus?: number; imageFocusX?: number } | null;
  /** P17: im Workspace als Vorlage angeboten */
  template?: boolean;
  /** ADR 0104: dieses Projekt ist der Entwurf einer Vorlage – zuletzt veröffentlichte, unveränderliche Fassung */
  templateRelease?: { id: string; version: number; publishedAt: string; publishedBy: string } | null;
  /** ADR 0104: dieses Projekt IST eine veröffentlichte Fassung (ohne Mitglieder, nicht bearbeitbar) */
  templateOf?: { draftId: string; version: number; publishedAt: string } | null;
  /** P20: wer Freigabelinks erzeugen darf (Standard: alle Mitglieder) */
  sharing?: 'members' | 'leads' | 'off';
  /** ADR 0215: Vorgabe „Im Verlauf antworten“ (fehlt = Arbeitsgruppe) */
  commentTaskReply?: boolean;
  /** P25: frühere Kürzel – Schlüssel mit ihnen bleiben auffindbar */
  formerKeys?: string[];
  /** Audit 0.36 F02: je Team die Personen, die die Projektleitung schon übernommen oder ausgeblendet hat */
  teamSeen?: Record<string, string[]>;
  /** ADR 0169 (W4): je Team die Personen, die über dieses Team übernommen wurden (Grundlage für „nicht mehr im Team“) */
  teamTaken?: Record<string, string[]>;
  /** P24: Phase (Standard „läuft“) und geplanter Zeitraum (YYYY-MM-DD) */
  phase?: 'planned' | 'active' | 'done';
  startDate?: string | null;
  endDate?: string | null;
  /** Vorlagen G01/G05/G13 (ADR 0062): Herkunft, benannte Stichtage, Fachrollen, installierte Bausteine, erster Schritt */
  blueprint?: { key: string; contentVersion: number; modules: string[] } | null;
  anchors?: { key: string; name: string; date: string | null; archived?: boolean }[];
  /** ADR 0103: Fachrolle → Person ODER Team der Arbeitsgruppe (beides ändert keine Rechte) */
  roles?: { key: string; name: string; userId: string | null; teamId?: string | null; archived?: boolean }[];
  /** Project-owned snapshots; undefined keeps the legacy catalog fallback until the first edit. */
  planSteps?: PlanStep[];
  planModules?: PlanModule[];
  firstStep?: string | null;
  /** ADR 0093: Projektserie – gemeinsame Kennung (= ID der ersten Ausgabe) und Nummer der Ausgabe */
  series?: { id: string; edition: number } | null;
  /** ADR 0080: Mitglieder, die Personendaten (Kontakte, Anmeldungen) sehen dürfen – die Leitung immer */
  peopleAccess?: string[];
  /** ADR 0081: Personendaten N Tage nach dem letzten Termin der Person löschen (fehlt/null = nie automatisch) */
  peopleRetentionDays?: number | null;
  /** ADR 0090: abgeschlossene Eingangsvorgänge N Tage nach dem Abschluss kürzen, Spam löschen (null = nie) */
  intakeRetentionDays?: number | null;
  /** ADR 0082: Beträge brutto oder netto (Standard brutto) */
  budgetBasis?: 'gross' | 'net';
  /** ADR 0087: Vorschlag für Freigabeverfahren aus der Vorlage (Rollen-Schlüssel) */
  approvalPreset?: { name: string; mode: 'all' | 'any'; roles: string[] }[];
  /** ADR 0125: Papierkorb – wer, und ob das Projekt vorher schon archiviert war (bleibt es beim Wiederherstellen) */
  trash?: { by: string; archivedBefore: boolean } | null;
}

export const project = pgTable(
  'project',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    /** P25: Kürzel für Aufgaben-Schlüssel (KURS-42), im Workspace eindeutig */
    key: text('key').notNull(),
    color: text('color'),
    settings: jsonb('settings').$type<ProjectSettings>().notNull().default(sql`'{}'::jsonb`),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastActivityAt: ts('last_activity_at').notNull().defaultNow(),
    archivedAt: ts('archived_at'),
    /** ADR 0125: im Papierkorb (zusätzlich archiviert); endgültig gelöscht nach `WERFT_TRASH_DAYS` */
    trashedAt: ts('trashed_at'),
  },
  (t) => [
    // Ziel für zusammengesetzte Fremdschlüssel: Kinder können nie in einem anderen Workspace hängen
    uniqueIndex('project_ws_id_idx').on(t.workspaceId, t.id),
    uniqueIndex('project_ws_key_idx').on(t.workspaceId, t.key),
    index('project_ws_idx').on(t.workspaceId),
  ],
);

export const projectMember = pgTable(
  'project_member',
  {
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id').notNull(),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    role: text('role').$type<ProjectRole>().notNull(),
    /**
     * Gäste (P15): Stufe und ob das ganze Projekt freigegeben ist (sonst nur Bereiche aus `project_grant`).
     * ADR 0063: bei Mitgliedern ist eine gesetzte Stufe ihr Zugangsprofil (null = uneingeschränkt).
     */
    guestAccess: text('guest_access').$type<GuestAccess>(),
    guestWhole: boolean('guest_whole').notNull().default(false),
    /** P21/ADR 0063: nur eigene Aufgaben (zugewiesen, ausdrücklich freigegeben) – Gäste und Mitglieder */
    guestOnlyAssigned: boolean('guest_only_assigned').notNull().default(false),
    /** ADR 0063: bei „nur eigene Aufgaben“ auch selbst angelegte (Bestand: an) */
    scopeCreated: boolean('scope_created').notNull().default(false),
    /** ADR 0063: Material der sichtbaren Bereiche (Dateien, Notizen, Gespräche) – aus = nur Aufgaben */
    scopeMaterial: boolean('scope_material').notNull().default(true),
    /** ADR 0113: Vorgänge im Eingang – 'assigned' = nur mir zugewiesene (null = alle sichtbaren) */
    scopeIntake: text('scope_intake').$type<'assigned'>(),
    /** ADR 0235: nur Gäste – freigegebene Werkzeuge (null = alle, die Gäste sehen dürfen); Aufgaben immer */
    guestTools: text('guest_tools').array().$type<ScopeTool[]>(),
    /** Projektinsel W09/W10: Gastzugang gilt bis einschließlich diesem Tag (null = unbefristet) – serverseitig geprüft */
    guestUntil: date('guest_until', { mode: 'string' }),
    version: integer('version').notNull().default(1),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.projectId, t.userId] }),
    index('project_member_user_idx').on(t.userId),
    foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
  ],
);

/** Vorgemerkte Mitgliedschaft; wirksam erst mit Annahme der Arbeitsgruppen-Einladung. */
export const projectInvitation = pgTable('project_invitation', {
  workspaceId: uuid('workspace_id').notNull(),
  projectId: uuid('project_id').notNull(),
  invitationId: uuid('invitation_id').notNull().references(() => invitation.id, { onDelete: 'cascade' }),
  createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
  createdAt: ts('created_at').notNull().defaultNow(),
}, t => [
  primaryKey({ columns: [t.projectId, t.invitationId] }),
  foreignKey({ columns: [t.workspaceId, t.projectId], foreignColumns: [project.workspaceId, project.id] }).onDelete('cascade').onUpdate('cascade'),
]);

/** Frühere Mitglieder und Gäste: Beiträge und Verlauf bleiben ohne E-Mail-Adresse lesbar. */
export const formerMember = pgTable(
  'former_member',
  {
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    userId: text('user_id').notNull(),
    name: text('name').notNull(),
    guest: boolean('guest').notNull().default(false),
    leftAt: ts('left_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] })],
);

/**
 * W10: ruhende Gastzugänge – abgelaufen oder durch die Notfallsperre angehalten. Die Mitgliedschaft ist entfernt
 * (damit jeder Leseweg sie automatisch nicht mehr sieht); der Schnappschuss stellt sie bei Verlängerung bzw. Entsperren
 * unverändert wieder her. Ausdrücklich widerrufene Zugänge werden aus dem Halt gelöscht und kommen nie zurück.
 */
export interface GuestHoldSnapshot {
  access: GuestAccess;
  wholeProject: boolean;
  onlyAssigned: boolean;
  /** ADR 0063 (fehlt in älteren Schnappschüssen: wie bisher = onlyAssigned bzw. an) */
  ownCreated?: boolean;
  material?: boolean;
  /** ADR 0235 (fehlt in älteren Schnappschüssen: alle) */
  tools?: GuestChoice[] | null;
  until: string | null;
  areaIds: string[];
  taskIds: string[];
  feed: { id: string; tokenHash: string; createdAt: string } | null;
  since: string;
}

export const guestHold = pgTable(
  'guest_hold',
  {
    workspaceId: uuid('workspace_id').notNull(),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    /** `links` (Abnahme 0.63): „Teilen per Link“ aus – nur Linkgäste */
    reason: text('reason').$type<'expired' | 'lock' | 'links'>().notNull(),
    snapshot: jsonb('snapshot').$type<GuestHoldSnapshot>().notNull(),
    heldBy: text('held_by'),
    heldAt: ts('held_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] }), index('guest_hold_ws_idx').on(t.workspaceId)],
);

/**
 * ADR 0122: persönliche Favoriten in der Lobby – nur für die Person selbst, ändern nichts an Rechten oder an der Lobby
 * anderer.
 */
export const projectFavorite = pgTable(
  'project_favorite',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.userId, t.projectId] })],
);

/**
 * ADR 0124: persönliche Lobby-Ordner (mit Unterordnern). Ordner ordnen nur die eigene Lobby – sie geben keine Rechte
 * und bauen nie die Lobby anderer um. Auflösen statt löschen: Inhalt rückt eine Ebene nach oben.
 */
export const lobbyFolder = pgTable(
  'lobby_folder',
  {
    id: uuid('id').primaryKey(),
    workspaceId: uuid('workspace_id')
      .notNull()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    parentId: uuid('parent_id'),
    name: text('name').notNull(),
    position: positionText('position').notNull(),
    createdAt: ts('created_at').notNull().defaultNow(),
  },
  (t) => [
    index('lobby_folder_owner_idx').on(t.workspaceId, t.userId),
    foreignKey({ columns: [t.parentId], foreignColumns: [t.id] }).onDelete('cascade'),
  ],
);

/** ADR 0124: Platz eines Projekts in der eigenen Lobby (fehlt = oberste Ebene) */
export const projectPlace = pgTable(
  'project_place',
  {
    userId: text('user_id')
      .notNull()
      .references(() => user.id, { onDelete: 'cascade' }),
    projectId: uuid('project_id')
      .notNull()
      .references(() => project.id, { onDelete: 'cascade' }),
    folderId: uuid('folder_id')
      .notNull()
      .references(() => lobbyFolder.id, { onDelete: 'cascade' }),
  },
  (t) => [primaryKey({ columns: [t.userId, t.projectId] }), index('project_place_folder_idx').on(t.folderId)],
);

/** 0.322 (ADR 0322): eigenes Bild zum Projektstand – ein Bild je Projekt, ausgeliefert über GET /projects/:pid/status-image */
export const projectStatusImage = pgTable('project_status_image', {
  projectId: uuid('project_id')
    .primaryKey()
    .references(() => project.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  bytes: bytea('bytes').notNull(),
  tag: text('tag').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
