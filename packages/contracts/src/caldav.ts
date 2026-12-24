import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/* ---------- CalDAV accesses for tasks (ADR 0370, proposal D2) ---------- */

/**
 * A CalDAV access is a personal account for task apps (Apple Reminders, DAVx5, Thunderbird, Home Assistant …): one
 * address, one app password, any number of lists. Each chosen project is one list; „Mein Tag“ is an optional
 * collection list. It acts as the person – it never shows more than the person sees in Werft – and only reaches the
 * task routes (allow list on the server). The password exists exactly once in the create answer.
 */
export const CALDAV_SCOPES = ['read', 'write'] as const;
export type CalDavScope = (typeof CALDAV_SCOPES)[number];

/** „Mein Tag“: off, only the chosen projects, or all projects of the workspace */
export const CALDAV_MYDAY = ['off', 'selected', 'all'] as const;
export const CALDAV_TASKS = ['mine', 'open'] as const;
export const CALDAV_DONE_DAYS = [0, 1, 7] as const;

export const calDavSettingsSchema = /* @__PURE__ */ (() =>
  z
    .object({
      myDay: z.enum(CALDAV_MYDAY),
      /** project lists: only tasks assigned to me, or all open tasks */
      tasks: z.enum(CALDAV_TASKS),
      /** only tasks with a due date */
      onlyDue: z.boolean(),
      /** how long finished tasks stay visible (days) */
      doneDays: z.union([z.literal(0), z.literal(1), z.literal(7)]),
      /** description as text in the notes */
      description: z.boolean(),
      /** new tasks created in „Mein Tag“ go to this project (one of the chosen projects); null = not possible */
      defaultProjectId: uuidSchema.nullable(),
    })
    .strict())();
export type CalDavSettings = z.infer<typeof calDavSettingsSchema>;

export const CALDAV_DEFAULT_SETTINGS: CalDavSettings = { myDay: 'selected', tasks: 'mine', onlyDue: false, doneDays: 1, description: true, defaultProjectId: null };

export const CALDAV_PROJECTS_MAX = 50;

export const createCalDavAccessInput = /* @__PURE__ */ (() =>
  z
    .object({
      opId: opIdSchema,
      id: uuidSchema,
      workspaceId: uuidSchema,
      name: z.string().trim().min(1, 'Bitte benennen, wofür der Zugang ist').max(80),
      scope: z.enum(CALDAV_SCOPES),
      /** days until it expires; null = no end */
      expiresInDays: z.union([z.literal(30), z.literal(90), z.literal(365)]).nullable(),
      projectIds: z.array(uuidSchema).max(CALDAV_PROJECTS_MAX),
      settings: calDavSettingsSchema,
    })
    .strict())();
export type CreateCalDavAccessInput = z.infer<typeof createCalDavAccessInput>;

export const updateCalDavAccessInput = /* @__PURE__ */ (() =>
  z
    .object({
      opId: opIdSchema,
      expectedVersion: z.number().int().nonnegative(),
      patch: patchOf({
        name: z.string().trim().min(1).max(80),
        scope: z.enum(CALDAV_SCOPES),
        projectIds: z.array(uuidSchema).max(CALDAV_PROJECTS_MAX),
        settings: calDavSettingsSchema,
      }),
    })
    .strict())();
export type UpdateCalDavAccessInput = z.infer<typeof updateCalDavAccessInput>;

/** Add or remove one project in one of my accesses (entry from the project) */
export const calDavProjectInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, on: z.boolean() }).strict())();

export interface CalDavAccessDto {
  id: string;
  workspaceId: string;
  name: string;
  /** first characters to recognise it (`wcal_ab12…`) */
  prefix: string;
  scope: CalDavScope;
  projectIds: string[];
  settings: CalDavSettings;
  createdAt: string;
  lastUsedAt: string | null;
  expiresAt: string | null;
  revokedAt: string | null;
  /** switched off by a policy of the workspace or instance (the access then delivers nothing) */
  disabled: boolean;
  version: number;
}

export interface CalDavAccessCreatedDto {
  access: CalDavAccessDto;
  /** only in this answer – never again */
  secret: string | null;
  /** server address for the client and the user name to enter */
  server: string;
  username: string;
}
