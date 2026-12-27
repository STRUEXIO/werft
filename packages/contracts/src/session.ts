import { z } from 'zod';
import type { WorkspaceDto } from './workspaces.js';

export interface MeDto {
  user: {
    id: string; name: string; email: string; isInstanceAdmin: boolean; image: string | null; updatedAt: string;
    /** F7, ADR 0282: delegated parts of the administration (users, audit, workspaces) */
    adminScopes?: ('users' | 'audit' | 'workspaces')[];
    /** Interface and mail language chosen in the account; `null` = follow the browser (mails: instance default) */
    language?: Language | null;
  };
  workspaces: WorkspaceDto[];
  /**
   * Approval 0.63: only for link guests – condition of access via the project link, so that open views can
   * clearly say why nothing is reachable anymore (rests: Share by link, emergency block, expired)
   */
  linkAccess?: { projectId: string; project: string; state: 'active' | 'paused' | 'locked' | 'expired' } | null;
  /** 0.151 (ADR 0153): personal representation (missing = never selected → System/Normal/Decent) */
  display?: DisplayPrefs | null;
  /** ADR 0318: the instance lets Werft fetch link addresses (title suggestion, link check) */
  linkLookup?: boolean;
  /** ADR 0360: the instance opens detail views full screen for people without a choice of their own */
  detailDefault?: 'full';
  /** ADR 0319: the AI assistant in the chat is available for this person */
  assistant?: boolean;
  /** ADR 0323: „@KI“ answers in chats for this person */
  assistantChat?: boolean;
  /** ADR 0324: „@KI“ answers in task comments for this person */
  assistantComments?: boolean;
  agents?: boolean;
  /** ADR 0327: „@KI“ in the project chat and in topic replies */
  assistantTalk?: boolean;
}

/* ---------- Languages (ADR 0244) ---------- */
/** Languages Werft ships complete texts for. English is the project language. */
export const LANGUAGES = ['en', 'de'] as const;
export type Language = (typeof LANGUAGES)[number];
export const languageInput = /* @__PURE__ */ (() => z.object({ language: z.enum(LANGUAGES).nullable() }).strict())();

/* ---------- 0.151 (ADR 0153): personal representation ---------- */
export const DISPLAY_THEMES = ['system', 'light', 'dark'] as const;
export const DISPLAY_DENSITIES = ['normal', 'compact'] as const;
export const DISPLAY_MOTIONS = ['subtle', 'reduced'] as const;
/** 0.200.0: Toolbar – Symbol + Text (automatically compact in case of lack of space), symbols only, text only */
export const DISPLAY_TOOLBARS = ['auto', 'icons', 'text'] as const;
/** ADR 0246: insight strips (small charts above a tool) – on/off for the person, and hidden per tool */
export const DISPLAY_INSIGHTS = ['on', 'off'] as const;
/** ADR 0248: „lively“ (font, colours, pictures, quieter rows) or „calm“ (the plain look before 0.242) */
export const DISPLAY_STYLES = ['lively', 'calm'] as const;
/** ADR 0373: project pages fitted (at most ~1440 px, centred like the lobby) or over the full window width */
export const DISPLAY_WIDTHS = ['fit', 'full'] as const;
export const INSIGHT_TOOLS = ['tasks', 'time', 'resources', 'goals', 'budget', 'events', 'approvals', 'intake', 'journal', 'files', 'polls'] as const;
export type InsightTool = (typeof INSIGHT_TOOLS)[number];
export interface DisplayPrefs {
  theme: (typeof DISPLAY_THEMES)[number];
  density: (typeof DISPLAY_DENSITIES)[number];
  motion: (typeof DISPLAY_MOTIONS)[number];
  toolbar: (typeof DISPLAY_TOOLBARS)[number];
  insights: (typeof DISPLAY_INSIGHTS)[number];
  insightsHidden: InsightTool[];
  style: (typeof DISPLAY_STYLES)[number];
  /** ADR 0373: width of project pages – `fit` when not set */
  width?: (typeof DISPLAY_WIDTHS)[number];
  /** ADR 0359/0360: detail views – `all` for every kind, single kinds as exceptions */
  details?: Partial<Record<DetailKind | 'all', DetailMode>>;
}
/** ADR 0359/0360: details that can open as a side panel or full screen */
export const DETAIL_KINDS = ['task', 'file', 'event', 'contact', 'intake', 'decision', 'poll', 'budget', 'goal', 'shift', 'journal'] as const;
export type DetailKind = (typeof DETAIL_KINDS)[number];
export type DetailMode = 'sheet' | 'full';
export const DEFAULT_DISPLAY_PREFS: DisplayPrefs = { theme: 'system', density: 'normal', motion: 'subtle', toolbar: 'auto', insights: 'on', insightsHidden: [], style: 'lively' };
// `toolbar`/`insights…` Optional: Older open clients do not send them yet
export const displayInput = /* @__PURE__ */ (() =>
  z
    .object({
      theme: z.enum(DISPLAY_THEMES),
      density: z.enum(DISPLAY_DENSITIES),
      motion: z.enum(DISPLAY_MOTIONS),
      toolbar: z.enum(DISPLAY_TOOLBARS).default('auto'),
      insights: z.enum(DISPLAY_INSIGHTS).default('on'),
      insightsHidden: z
        .array(z.enum(INSIGHT_TOOLS))
        .max(INSIGHT_TOOLS.length * 2)
        .default([])
        .transform((x) => INSIGHT_TOOLS.filter((k) => x.includes(k))),
      style: z.enum(DISPLAY_STYLES).default('lively'),
      width: z.enum(DISPLAY_WIDTHS).default('fit'),
      details: z
        .object({ all: z.enum(['sheet', 'full']).optional(), task: z.enum(['sheet', 'full']).optional(), file: z.enum(['sheet', 'full']).optional(), event: z.enum(['sheet', 'full']).optional(), contact: z.enum(['sheet', 'full']).optional(), intake: z.enum(['sheet', 'full']).optional(), decision: z.enum(['sheet', 'full']).optional(), poll: z.enum(['sheet', 'full']).optional(), budget: z.enum(['sheet', 'full']).optional(), goal: z.enum(['sheet', 'full']).optional(), shift: z.enum(['sheet', 'full']).optional(), journal: z.enum(['sheet', 'full']).optional() })
        .strict()
        .optional(),
    })
    .strict())();

/** Public before the notification */
export interface PublicConfigDto {
  instanceName: string;
  logo?: string | null;
  /** 0.151: Logo for dark background and own favicon of the instance */
  logoDark?: string | null;
  favicon?: string | null;
  /** 0.154 (ADR 0156): effective upload limit (sheet, attachments, versions) for early response */
  maxUploadBytes?: number;
  color?: string | null;
  version: string;
  needsSetup: boolean;
  mailEnabled: boolean;
  passkeys: boolean;
  loginProviders?: import('./identity.js').LoginProviderDto[];
}

/** ADR 0360: how detail views open for people who have not chosen (instance administration) */
export const detailDefaultInput = /* @__PURE__ */ (() => z.object({ opId: z.string().min(8).max(100), mode: z.enum(['sheet', 'full']) }).strict())();
export interface DetailDefaultDto {
  mode: 'sheet' | 'full';
}
