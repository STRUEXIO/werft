import { z } from 'zod';
import { SHARE_KINDS, type ShareKind } from '@werft/domain';
import type { SharedPlanDto } from './plans.js';
import type { PublicRunSheetDto } from './runsheets.js';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';
import { JOURNAL_KINDS, type JournalKind } from './journal.js';
import type { PublicBrandDto } from './administration.js';

/**
 * Share links (P20, ADR 0023): Make a page, file or task readable for people without an account – with
 * expiration, optional password, revocation and protocol.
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
/** Additional content is turned off for old links and older API clients. */
export const taskShareScopeSchema = z.object({
  files: z.boolean().default(false), properties: z.boolean().default(false),
  people: z.boolean().default(false), comments: z.boolean().default(false), subtasks: z.boolean().default(false),
});
export type TaskShareScope = z.infer<typeof taskShareScopeSchema>;
/**
 * ADR 0214: Volume of a journal link. Goal is the whole project ()targetId = project or a section with
 * sub-sections. Empty species = all species. Without indication, only date, type, title and text apply.
 */
export const journalShareScopeSchema = z.object({
  kinds: z.array(z.enum(JOURNAL_KINDS)).max(JOURNAL_KINDS.length).default([]),
  from: daySchema.nullable().default(null),
  until: daySchema.nullable().default(null),
  /** Names of authors and mentioned persons (otherwise “person”) */
  people: z.boolean().default(false),
  /** Images in text and attachments */
  attachments: z.boolean().default(false),
  /** Title of linked content (text only, without jumping into the project) */
  links: z.boolean().default(false),
  /** Range names and range filters */
  areas: z.boolean().default(false),
  /** Display when opening – guests can switch */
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
  /** last valid day (inclusive); zero = without expiration */
  expiresOn: daySchema.nullable().default(null),
  password: passwordSchema.nullable().default(null),
  /** P22: only pages – who has the link, writes without account with (versions as return route) */
  edit: z.boolean().default(false),
  taskScope: taskShareScopeSchema.optional(),
  materialScope: materialShareScopeSchema.optional(),
  fileVersionId: uuidSchema.nullable().optional(),
  /** ADR 0214: Journal only – scope and title (several links per destination) */
  journalScope: journalShareScopeSchema.optional(),
  label: labelSchema.nullable().default(null),
});
export type CreateShareInput = z.infer<typeof createShareInput>;

export const updateShareInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().positive().optional(),
  patch: patchOf({ expiresOn: daySchema.nullable(), password: passwordSchema.nullable(), edit: z.boolean(), taskScope: taskShareScopeSchema, materialScope: materialShareScopeSchema, fileVersionId: uuidSchema.nullable(), journalScope: journalShareScopeSchema, label: labelSchema.nullable() }),
});
export type UpdateShareInput = z.infer<typeof updateShareInput>;

export const unlockShareInput = z.object({ password: z.string().min(1).max(200) });

export interface ShareAccessDto {
  at: string;
  /** View, download, wrong password or (P22) co-written – then with name */
  result: 'view' | 'download' | 'denied' | 'edit' | 'upload';
  name?: string;
}

/** P22: Name under which someone without an account co-writes via a link */
export const linkEditorName = z.string().trim().min(1, 'Bitte einen Namen angeben').max(40);

export interface ShareLinkDto {
  materialScope?: MaterialShareScope | null;
  fileVersionId: string | null;
  id: string;
  version: number;
  taskScope: TaskShareScope;
  /** ADR 0214: only for journal links */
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
  /** P22: Page may be co-written via the link */
  edit: boolean;
  accessCount: number;
  lastAccessAt: string | null;
  /** may change and withdraw (who created it or the project management) */
  canManage: boolean;
  /** only in a single view */
  log?: ShareAccessDto[];
}

export interface SharedTaskFile {
  id: string; name: string; size: number; mime: string;
  downloadUrl: string; previewUrl: string; officeUrl: string; officePdfUrl: string;
}
/** Public View – only shared content, no internal personal IDs or project links. */
export interface PublicShareDto {
  material?: { scope: MaterialShareScope; maxUploadBytes: number; folder: boolean };
  kind: ShareKind;
  title: string;
  project: string;
  /** Design of the project (color, logo) – Guest pages follow the look of the app */
  brand?: PublicBrandDto;
  /** `edit`: co-write via `/api/s/:token/collab` (P22) */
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
  /** ADR 0214: Journal – Entries come pages by pages via `/api/s/:token/journal` */
  journal?: PublicJournalInfo;
  /** ADR 0342: Schedule – live, without re-counting via `dataUrl` */
  runsheet?: PublicRunSheetDto;
  /** ADR 0357: Plan – Drawing, Legend, PDF */
  plan?: SharedPlanDto;
}

/** What a journal link shows; filters of view only move within this scope. */
export interface PublicJournalInfo {
  /** zero = whole project */
  area: string | null;
  kinds: JournalKind[];
  from: string | null;
  until: string | null;
  people: boolean;
  attachments: boolean;
  links: boolean;
  /** only with domain name: selectable domains */
  areas: { id: string; name: string }[] | null;
  /** Presentation when opening: graphic (timeline, cracks) or simply (list) */
  view: 'visual' | 'simple';
}
export interface PublicJournalFile { name: string; mime: string; size: number; image: boolean; downloadUrl: string; previewUrl: string | null }
export interface PublicJournalEntry {
  key: string;
  title: string;
  kind: JournalKind;
  occurredOn: string;
  /** masked HTML generated by the server from the journal text */
  html: string;
  /** Version > 1: last amended */
  updatedAt: string | null;
  area?: string | null;
  author?: string | null;
  files?: PublicJournalFile[];
  /** ADR 0216: Type, key (task) and title – only with “Linked content”; origin separated */
  links?: PublicJournalLink[];
  origin?: PublicJournalLink | null;
}
export interface PublicJournalLink { kind: string; title: string; done: boolean; key?: string | null; taskTitle?: string | null }
export interface PublicJournalPage { items: PublicJournalEntry[]; next: string | null; total: number }

/** Briefing AF26: Recipient Preview of a Content – Actual View Per Person; Read Only */
export interface AudiencePersonDto {
  userId: string;
  name: string;
  role: 'lead' | 'member' | 'guest';
  /** effective level for this content; zero = does not see it */
  level: 'edit' | 'execute' | 'comment' | 'view' | null;
  /** Reason: lead, member, area hidden, guest neckline, individually shared task, outside the guest neckline */
  reason: 'lead' | 'member' | 'area-hidden' | 'guest-scope' | 'guest-task' | 'guest-outside';
  areaName: string | null;
}
export interface AudienceDto {
  title: string;
  kind: ShareKind;
  /** Project setting “Share by link” */
  sharing: 'members' | 'leads' | 'off';
  /** can be shared via link (not in an area "only for the team") */
  linkable: boolean;
  /** only for project management, otherwise zero */
  people: AudiencePersonDto[] | null;
}
