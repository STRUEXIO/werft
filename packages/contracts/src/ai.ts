import { z } from 'zod';
import type { FormField } from './intake.js';
import { opIdSchema, uuidSchema } from './common.js';

/* ---------- F15 (ADR 0294): optional AI with an endpoint of your own choice ---------- */

export const AI_KINDS = ['openai', 'azure', 'anthropic'] as const;
export type AiKind = (typeof AI_KINDS)[number];

/** ADR 0330: groups of AI functions that can use their own model on the same endpoint; empty = the default model */
export const AI_USES = ['assistant', 'reading', 'writing', 'planning', 'routine'] as const;
export type AiUse = (typeof AI_USES)[number];
export type AiModels = Partial<Record<AiUse, string>>;
export const aiModelsSchema = /* @__PURE__ */ (() => z.object(Object.fromEntries(AI_USES.map((u) => [u, z.string().trim().max(120).optional()])) as Record<AiUse, z.ZodOptional<z.ZodString>>).strict())();

export interface AiConfigDto {
  configured: boolean;
  kind: AiKind | null;
  baseUrl: string | null;
  model: string | null;
  /** ADR 0330: own models per group of functions (only the ones set) */
  models: AiModels;
  hasKey: boolean;
  setAt: string | null;
}
export const aiConfigInput = /* @__PURE__ */ (() =>
  z
    .object({
      opId: opIdSchema,
      /** openai = every OpenAI-compatible endpoint (OpenAI, Mistral, Ollama, vLLM, LM Studio …); azure = Azure OpenAI deployment; anthropic = Claude API */
      kind: z.enum(AI_KINDS),
      baseUrl: z.string().trim().url().max(300),
      model: z.string().trim().min(1).max(120),
      /** ADR 0330: own model per group; missing or empty = default model */
      models: aiModelsSchema.optional(),
      /** null/absent = keep the saved key; '' = no key (local models) */
      apiKey: z.string().trim().max(1000).nullable().optional(),
    })
    .strict())();

/** whether AI can be used here and where requests go (shown before sending) */
export interface AiStatusDto {
  enabled: boolean;
  host: string | null;
  model: string | null;
  /** ADR 0330: the model each group of functions uses (own model or the default) */
  models?: Record<AiUse, string>;
  /** ADR 0329: the project keeps an AI journal – results the person takes over are noted there */
  journal?: boolean;
}
export interface AiSummaryDto {
  text: string;
  model: string;
  host: string;
}
export const aiTasksInput = /* @__PURE__ */ (() => z.object({ goal: z.string().trim().min(10).max(4000) }).strict())();
export interface AiTasksDto {
  tasks: { title: string; note: string | null }[];
  model: string;
  host: string;
}

/** ADR 0309: tasks taken from any text (mail, notes, minutes) – a preview; nothing is created without the person */
export const aiExtractInput = /* @__PURE__ */ (() => z.object({ text: z.string().trim().min(10).max(75_000) }).strict())();
export interface AiExtractDto {
  tasks: {
    title: string;
    note: string | null;
    due: string | null;
    assigneeId: string | null;
    assigneeName: string | null;
    /** ADR 0369: a task in the project with the same title (plain comparison, no AI) – suggested unticked */
    existing?: { id: string; title: string; done: boolean } | null;
  }[];
  model: string;
  host: string;
  /** the AI answer was cut off – the list may be incomplete (0.371.3) */
  cut?: boolean;
}

/** ADR 0369: summary of a whole note – a preview the person inserts or copies */
export const aiNoteSummaryInput = /* @__PURE__ */ (() => z.object({ text: z.string().trim().min(40).max(75_000) }).strict())();
export interface AiNoteSummaryDto {
  text: string;
  model: string;
  host: string;
}

/** F15 (ADR 0295): draft of a status report – edited and passed on by people, never sent automatically */
export interface AiReportDto {
  /** suggested project status (the project lead decides) */
  health: 'on_track' | 'at_risk' | 'critical' | null;
  /** short note for the project status (at most 280 characters) */
  note: string | null;
  text: string;
  model: string;
  host: string;
}
/** ADR 0296: weekly status report draft by mail for oneself (1 = Monday … 5 = Friday; null = off) */
export const aiWeeklyInput = /* @__PURE__ */ (() => z.object({ weekday: z.number().int().min(1).max(5).nullable() }).strict())();
export interface AiWeeklyDto {
  weekday: number | null;
  /** a mail server is set up */
  mail: boolean;
}

/** ADR 0310: sorting suggestion for one intake item – nothing changes until the person takes it over */
export interface AiTriageDto {
  summary: string;
  reason: string | null;
  area: { id: string; name: string } | null;
  assignee: { id: string; name: string } | null;
  state: 'clarify' | 'spam' | null;
  needsReply: boolean | null;
  model: string;
  host: string;
}

/** ADR 0311: form drafted from a description – the person reviews it and creates it as a draft */
export const aiFormInput = /* @__PURE__ */ (() => z.object({ description: z.string().trim().min(10).max(4000) }).strict())();
export interface AiFormDto {
  title: string;
  intro: string;
  confirm: string;
  fields: FormField[];
  verifyEmail: boolean;
  model: string;
  host: string;
}

/** ADR 0312: writing help on a selected passage – the result is a preview; the editor replaces nothing on its own */
export const AI_WRITE_ACTIONS = ['shorten', 'rephrase', 'simplify', 'fix', 'translate'] as const;
export const aiWriteInput = /* @__PURE__ */ (() =>
  z.object({ text: z.string().trim().min(2).max(8000), action: z.enum(AI_WRITE_ACTIONS), target: z.enum(['de', 'en']).optional() }).strict())();
export interface AiWriteDto {
  text: string;
  model: string;
  host: string;
}

/** ADR 0313: minutes assistant – notes or a transcript of one event → suggestions for the protocol note and tasks */
export const aiMinutesInput = /* @__PURE__ */ (() => z.object({ eventId: z.string().uuid(), text: z.string().trim().min(20).max(30_000) }).strict())();
export interface AiMinutesDto {
  discussed: string[];
  decisions: string[];
  open: string[];
  tasks: AiExtractDto['tasks'];
  model: string;
  host: string;
}

/* ---------- ADR 0319: AI assistant in the chat ---------- */

/** A found item the answer refers to with [n] */
export interface AssistantSourceDto {
  n: number;
  hit: import('./search.js').SearchContentHit;
  workspaceName: string;
}
export interface AssistantMessageDto {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  sources: AssistantSourceDto[];
  createdAt: string;
}
export interface AssistantDto {
  /** AI endpoint host and model the questions go to */
  host: string;
  model: string;
  items: AssistantMessageDto[];
}
export const assistantAskInput = z.object({
  opId: opIdSchema,
  text: z.string().trim().min(1).max(2000),
  /** where the person is – found items there come first */
  projectId: uuidSchema.optional(),
  workspaceId: uuidSchema.optional(),
}).strict();
export const ASSISTANT_MODES = ['off', 'all', 'people'] as const;
export interface AssistantSettings {
  mode: (typeof ASSISTANT_MODES)[number];
  /** with mode „people“: who may use it */
  userIds: string[];
  /** ADR 0323: also answers „@KI“ in group and direct chats (only for people who may use the assistant) */
  chat?: boolean;
  /** ADR 0324: also answers „@KI“ in task comments */
  comments?: boolean;
  /** ADR 0326: projects may let the AI write day or week summaries into their journal (independent of the chat modes) */
  journal?: boolean;
  /** ADR 0327: also answers „@KI“ in the project chat and in topic replies */
  talk?: boolean;
}
export interface AssistantSettingsDto extends AssistantSettings {
  people: { id: string; name: string; email: string }[];
}
export const assistantSettingsInput = z.object({ opId: opIdSchema, mode: z.enum(ASSISTANT_MODES), userIds: z.array(z.string().min(1).max(100)).max(500).default([]), chat: z.boolean().optional(), comments: z.boolean().optional(), journal: z.boolean().optional(), talk: z.boolean().optional() }).strict();

/* ADR 0325: suggestions of the AI that a person takes over with a button (the AI never changes anything itself) */
export const AI_ACTION_TYPES = ['subtask', 'task', 'checklist', 'event', 'note', 'link', 'due', 'assign'] as const;
export type AiActionType = (typeof AI_ACTION_TYPES)[number];
export interface AiActionResult { kind: string; id: string; title: string }
export interface AiActionDto {
  id: string;
  type: AiActionType;
  /** subtask, task, event, note */
  title?: string;
  /** subtask, task, due (YYYY-MM-DD) */
  due?: string | null;
  /** subtask, task, assign: a project member (never a guest) */
  assigneeId?: string | null;
  assigneeName?: string | null;
  /** checklist */
  items?: string[];
  /** event: day, optional start time (HH:MM) and duration */
  day?: string;
  time?: string | null;
  minutes?: number | null;
  /** note: plain text (paragraphs, „- “ lists) */
  text?: string;
  /** link: an item the assistant found (visible to all readers) */
  ref?: AssistantSourceDto;
  state: 'open' | 'done' | 'dismissed';
  by?: string | null;
  at?: string | null;
  result?: AiActionResult[];
}
export const aiActionStateInput = z.object({ opId: opIdSchema, state: z.enum(['done', 'dismissed']), result: z.array(z.object({ kind: z.string().min(1).max(20), id: uuidSchema, title: z.string().max(300) })).max(30).optional() }).strict();

/* ---------- ADR 0329: more AI helpers (status, reply, files, form evaluation, agenda, project plan) ---------- */

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** Taking over a result: noted in the AI journal when the project keeps one */
export interface AiJournalNoteDto {
  written: boolean;
}

/** Assessment of the project status for the status card (the lead takes it over or not) */
export interface AiHealthDto {
  kind: 'on_track' | 'at_risk' | 'critical';
  note: string;
  reasons: string[];
  resultId: string;
  model: string;
  host: string;
}

/** Draft of a reply to the sender of an intake item – never sent by the AI */
export const aiReplyInput = /* @__PURE__ */ (() => z.object({ hint: z.string().trim().max(1000).optional(), tone: z.enum(['formal', 'friendly']).optional() }).strict())();
export interface AiReplyDto {
  text: string;
  /** names of notes and files from the project that the draft draws on */
  used: { kind: 'page' | 'file'; id: string; title: string }[];
  model: string;
  host: string;
}

/** Understanding a file: summary, tasks, or an answer to a question */
export const AI_FILE_MODES = ['summary', 'tasks', 'ask'] as const;
export const aiFileInput = /* @__PURE__ */ (() => z.object({ mode: z.enum(AI_FILE_MODES), question: z.string().trim().min(3).max(1000).optional() }).strict().refine((x) => x.mode !== 'ask' || !!x.question, 'Bitte eine Frage stellen.'))();
export interface AiFileDto {
  mode: (typeof AI_FILE_MODES)[number];
  text: string;
  tasks: AiExtractDto['tasks'];
  /** only the beginning of a long file was read */
  truncated: boolean;
  resultId: string;
  model: string;
  host: string;
}

/** Evaluation of form submissions: counts computed by Werft, free text summarised by the AI */
export const aiFormEvalInput = /* @__PURE__ */ (() => z.object({ focus: z.string().trim().max(500).optional() }).strict())();
export interface AiFormEvalField {
  key: string;
  label: string;
  kind: string;
  answered: number;
  counts?: { value: string; n: number }[];
  avg?: number | null;
  min?: number | null;
  max?: number | null;
}
export interface AiFormEvalDto {
  title: string;
  total: number;
  fields: AiFormEvalField[];
  summary: string;
  points: { text: string; n: number }[];
  wishes: string[];
  resultId: string;
  model: string;
  host: string;
}

/** Agenda proposal for an event */
export interface AiAgendaDto {
  items: { title: string; note: string | null; minutes: number | null; ref: { kind: string; id: string; title: string } | null }[];
  model: string;
  host: string;
}

/** Project plan from a description – lists, tasks (due dates counted back from the key date), milestones, dates */
/** ADR 0336: with attached material the description may be short – the files carry the content */
export const AI_PLAN_MAX_MATERIAL = 6;
export const aiPlanInput = /* @__PURE__ */ (() =>
  z
    .object({ name: z.string().trim().min(1).max(200), description: z.string().trim().max(6000), keyDate: day.optional(), start: day.optional(), materialIds: z.array(uuidSchema).max(AI_PLAN_MAX_MATERIAL).optional() })
    .strict()
    .refine((x) => x.description.length >= 20 || (x.materialIds?.length ?? 0) > 0, { path: ['description'], message: 'Bitte das Projekt mit ein paar Sätzen beschreiben oder Dateien anhängen.' }))();
/** ADR 0336: a file read for „Mit KI planen“ – only the extracted text is kept (one day) */
export interface AiPlanMaterialDto {
  id: string;
  name: string;
  kind: 'table' | 'text';
  sheets: number;
  rows: number;
  chars: number;
  truncated: boolean;
}
export interface AiPlanTask {
  title: string;
  note: string | null;
  due: string | null;
  milestone: boolean;
}
export interface AiPlanDto {
  lists: { name: string; tasks: AiPlanTask[] }[];
  events: { title: string; day: string; time: string | null }[];
  resultId: string;
  model: string;
  host: string;
}
/** after the plan was created: switch on the AI journal (optional) and note the plan there */
export const aiPlanNoteInput = /* @__PURE__ */ (() => z.object({ resultId: uuidSchema, journal: z.enum(['off', 'daily', 'weekly']).optional(), events: z.boolean().optional() }).strict())();

/** ADR 0331: Modelle abfragen, bevor die Schnittstelle gespeichert ist (Schlüssel wie beim Speichern) */
export const aiModelsListInput = /* @__PURE__ */ (() =>
  z
    .object({
      kind: z.enum(AI_KINDS),
      baseUrl: z.string().trim().url().max(300),
      /** null/absent = gespeicherter Schlüssel (gleiche Adresse); '' = ohne Schlüssel */
      apiKey: z.string().trim().max(1000).nullable().optional(),
    })
    .strict())();
export interface AiModelsListDto {
  /** Modelle, die Text erzeugen, sortiert (bekannte zuerst) */
  models: string[];
  /** azure: Bereitstellungen lassen sich nicht abfragen – Namen von Hand eintragen */
  unsupported?: boolean;
}
