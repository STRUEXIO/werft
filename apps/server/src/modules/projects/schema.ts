import { boolean, date, foreignKey, index, integer, jsonb, pgTable, primaryKey, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { sql } from 'drizzle-orm';
import type { GuestAccess, GuestChoice, ProjectRole, ProjectTool, ScopeTool } from '@werft/domain';
import type { PlanModule, PlanStep } from '@werft/contracts';
import { user } from '../../platform/db/authSchema.js';
import { bytea, positionText, ts } from '../../platform/db/types.js';
import { workspace, invitation } from '../workspaces/schema.js';

/**
 * Project configuration: which tools and structures are available. Separate from personal view preferences and
 * permissions (ADR 0006). Empty = simple start.
 */
export interface ProjectSettings {
  /** F12 (ADR 0288): customer, cost centre and billable flag for the time evaluation across projects */
  billing?: { customer: string | null; costCenter: string | null; billable: boolean; quotaHours?: number | null; quotaAlert?: number; quotaNotified?: { month: string; level: 'alert' | 'over' } | null } | null;
  /** Tools connected beyond tasks (P9: 'overview'; more in Level 2) */
  tools?: string[];
  /** ADR 0326: AI journal – day or week summaries; `by` = lead who switched it on (acts for links) */
  aiJournal?: { mode: 'off' | 'daily' | 'weekly'; by: string } | null;
  /** Home of the project; Standard: Task list (Rule R3) */
  home?: 'tasks' | ProjectTool;
  /** Project Island W07: Order of the toolbar incl. 'tasks'; missing = previously visible order */
  order?: string[];
  generalAreaPosition?: string | null;
  generalAreaHidden?: boolean;
  /** W10: Emergency blocking of external accesses (guests, sharing links, guest invitations) – works when access decisions are made */
  externalLock?: { by: string | null; at: string; reason: string } | null;
  /** W03/W04: Display specification for list and board */
  display?: { list: { density: 'compact' | 'comfortable'; wrap: boolean; props: string[] }; board: { mode: 'compact' | 'normal' | 'visual'; props: string[] } } | null;
  /** Audit F07: short purpose (overview) */
  purpose?: string | null;
  /** ADR 0345: data notice shown in the project */
  dataNotice?: string | null;
  /** ADR 0350: place of the project */
  site?: { label: string; address: string; note: string } | null;
  /** 0.155 (ADR 0157): Cards of the overview (missing/zero = preselection from the tools) */
  overviewCards?: string[] | null;
  overviewBlocks?: string[] | null;
  /** ADR 0334: Widgets of the Overview */
  overviewWidgets?: import('@werft/contracts').OverviewWidget[] | null;
  /** Project status on the overview (P9) */
  /** 0.322: `image` = photo of the library (URL) or `upload:<tag>` (Bytes in project_status_image) */
  health?: { kind: 'on_track' | 'at_risk' | 'critical'; note: string | null; by: string | null; at: string; image?: string | null; imageFocus?: number; imageFocusX?: number } | null;
  /** P17: offered as a template in the workspace */
  template?: boolean;
  /** ADR 0104: this project is the draft of a template – last published, immutable version */
  templateRelease?: { id: string; version: number; publishedAt: string; publishedBy: string } | null;
  /** ADR 0104: this project IS a published version (without members, not editable) */
  templateOf?: { draftId: string; version: number; publishedAt: string } | null;
  /** P20: who is allowed to create release links (standard: all members) */
  sharing?: 'members' | 'leads' | 'off';
  /** ADR 0215: Specification “Respond in the course” (missing = workspace) */
  commentTaskReply?: boolean;
  /** P25: earlier abbreviations – keys with them remain findable */
  formerKeys?: string[];
  /** Audit 0.36 F02: per team, the people who have already taken over or hidden the project management */
  teamSeen?: Record<string, string[]>;
  /** ADR 0169 (W4): per team, the persons who have been transferred via this team (base for "no longer in the team") */
  teamTaken?: Record<string, string[]>;
  /** P24: phase (standard “running”) and planned time period (YYYY-MM-DD) */
  phase?: 'planned' | 'active' | 'done';
  startDate?: string | null;
  endDate?: string | null;
  /** Templates G01/G05/G13 (ADR 0062): Origin, dates, roles, installed building blocks, first step */
  blueprint?: { key: string; contentVersion: number; modules: string[] } | null;
  anchors?: { key: string; name: string; date: string | null; archived?: boolean }[];
  /** ADR 0103: Professional role → Person or Team of the workspace (both do not change rights) */
  roles?: { key: string; name: string; userId: string | null; teamId?: string | null; archived?: boolean }[];
  /** Project-owned snapshots; undefined keeps the legacy catalog fallback until the first edit. */
  planSteps?: PlanStep[];
  planModules?: PlanModule[];
  firstStep?: string | null;
  /** ADR 0093: Project series – common identifier (= ID of the first edition) and number of the edition */
  series?: { id: string; edition: number } | null;
  /** ADR 0080: Members who are allowed to see personal data (contacts, registrations) – the line always */
  peopleAccess?: string[];
  /** ADR 0081: Delete personal data N days after the last event of the person (missing/zero = never automatically) */
  peopleRetentionDays?: number | null;
  /** ADR 0090: Completed inputs truncate N days after completion, delete spam (zero = never) */
  intakeRetentionDays?: number | null;
  /** ADR 0082: Gross or net amounts (standard gross) */
  budgetBasis?: 'gross' | 'net';
  /** ADR 0087: Proposal for approval procedures from the template (role key) */
  approvalPreset?: { name: string; mode: 'all' | 'any'; roles: string[] }[];
  /** ADR 0125: Recycle bin – who, and whether the project was previously archived (it remains on restoration) */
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
    /** P25: Abbreviation for task keys (course-42), unique in the workspace */
    key: text('key').notNull(),
    color: text('color'),
    settings: jsonb('settings').$type<ProjectSettings>().notNull().default(sql`'{}'::jsonb`),
    version: integer('version').notNull().default(1),
    createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
    createdAt: ts('created_at').notNull().defaultNow(),
    lastActivityAt: ts('last_activity_at').notNull().defaultNow(),
    archivedAt: ts('archived_at'),
    /** ADR 0125: in the Recycle Bin (additionally archived); finally deleted after `WERFT_TRASH_DAYS` */
    trashedAt: ts('trashed_at'),
  },
  (t) => [
    // Aim for composite foreign keys: Kids can never hang in another workspace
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
    manageTools: boolean('manage_tools').notNull().default(false),
    /**
     * Guests (P15): Level and whether the whole project is released (other than areas only) `project_grant`. ADR
     * 0063: for members, a set level is their access profile (zero = unrestricted).
     */
    guestAccess: text('guest_access').$type<GuestAccess>(),
    guestWhole: boolean('guest_whole').notNull().default(false),
    /** P21/ADR 0063: only own tasks (assigned, expressly released) – guests and members */
    guestOnlyAssigned: boolean('guest_only_assigned').notNull().default(false),
    /** ADR 0063: for "own tasks only" also self-created (stock: on) */
    scopeCreated: boolean('scope_created').notNull().default(false),
    /** ADR 0063: Material of visible areas (files, notes, conversations) – from = only tasks */
    scopeMaterial: boolean('scope_material').notNull().default(true),
    /** ADR 0113: Tasks in the input – 'assigned' = only assigned to me (zero = all visible) */
    scopeIntake: text('scope_intake').$type<'assigned'>(),
    /** ADR 0235: Guests only – shared tools (zero = all guests are allowed to see); tasks always */
    guestTools: text('guest_tools').array().$type<ScopeTool[]>(),
    /** Project Island W09/W10: Guest access valid until this day (zero = permanent) – checked on the server side */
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

/** Membership earmarked; effective only upon acceptance of the Workspace Invitation. */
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

/** Previous members and guests: Posts and history remain readable without an email address. */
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
 * W10: Resting guest accesses – expired or stopped by the emergency block. Membership is removed (so that each
 * reading path automatically no longer sees it); the snapshot restores it unchanged when extended or unlocked.
 * Expressly revoked accesses are deleted from the stop and never come back.
 */
export interface GuestHoldSnapshot {
  access: GuestAccess;
  wholeProject: boolean;
  onlyAssigned: boolean;
  /** ADR 0063 (missing in older snapshots: as before = onlyAssigned or on) */
  ownCreated?: boolean;
  material?: boolean;
  /** ADR 0235 (missing in older snapshots: all) */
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
    /** `links` (approval 0.63): "Share by link" - only link guests */
    reason: text('reason').$type<'expired' | 'lock' | 'links'>().notNull(),
    snapshot: jsonb('snapshot').$type<GuestHoldSnapshot>().notNull(),
    heldBy: text('held_by'),
    heldAt: ts('held_at').notNull().defaultNow(),
  },
  (t) => [primaryKey({ columns: [t.projectId, t.userId] }), index('guest_hold_ws_idx').on(t.workspaceId)],
);

/**
 * ADR 0122: personal favorites in the lobby – only for the person himself, do not change rights or the lobby of
 * others.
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
 * ADR 0124: personal lobby folders (with subfolders). Folders only arrange their own lobby - they give no
 * rights and never rebuild the lobby of others.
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

/** ADR 0124: Place of a project in your own lobby (missing = top level) */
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

/** 0.322 (ADR 0322): own image for the project status – one image per project, delivered via GET /projects/:pid/status-image */
export const projectStatusImage = pgTable('project_status_image', {
  projectId: uuid('project_id')
    .primaryKey()
    .references(() => project.id, { onDelete: 'cascade' }),
  type: text('type').notNull(),
  bytes: bytea('bytes').notNull(),
  tag: text('tag').notNull(),
  updatedAt: ts('updated_at').notNull().defaultNow(),
});
