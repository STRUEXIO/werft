import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';
import { eventWhenSchema, type EventWhen } from './schedule.js';

/* ---------- Votes and events (votes)ADR 0307 ---------- */

/**
 * Two types: `dates` – date suggestions, per suggestion Yes / Perhaps (switch off) / No; `choice` – answers to
 * the election, one or more. Vote is allowed to all who see the vote (even guests, if the tool is released for
 * them); create lead and members with `edit'; change, close, delete the creator and lead. `hideVotes`: answers
 * of others only after closing (the lead and creator see them).
 */
export const POLL_KINDS = ['dates', 'choice'] as const;
export type PollKind = (typeof POLL_KINDS)[number];
export const POLL_STATES = ['open', 'closed'] as const;
export type PollState = (typeof POLL_STATES)[number];
export const POLL_ANSWERS = ['yes', 'maybe', 'no'] as const;
export type PollAnswer = (typeof POLL_ANSWERS)[number];
export const POLL_OPTIONS_MAX = 30;

/** A proposal: text (selection) or date (full day or time, without series) */
export const pollOptionSchema = z.object({
  id: uuidSchema,
  label: z.string().trim().max(200).nullable().optional(),
  when: eventWhenSchema.nullable().optional(),
});
export type PollOptionInput = z.infer<typeof pollOptionSchema>;

const fields = {
  title: z.string().trim().min(1, 'Bitte einen Titel angeben').max(200),
  description: z.string().trim().max(5000).nullable(),
  multiple: z.boolean(),
  allowMaybe: z.boolean(),
  hideVotes: z.boolean(),
  deadline: daySchema.nullable(),
  options: z.array(pollOptionSchema).min(2, 'Bitte mindestens zwei Vorschläge angeben').max(POLL_OPTIONS_MAX, `Höchstens ${POLL_OPTIONS_MAX} Vorschläge`),
};

const optionsFit = (kind: PollKind, options: PollOptionInput[]) =>
  options.every((o) => (kind === 'dates' ? !!o.when : !!o.label?.trim())) && new Set(options.map((o) => o.id)).size === options.length;

export const createPollInput = z
  .object({
    opId: opIdSchema,
    id: uuidSchema,
    kind: z.enum(POLL_KINDS),
    areaId: uuidSchema.nullable().optional(),
    title: fields.title,
    description: fields.description.optional(),
    multiple: fields.multiple.default(true),
    allowMaybe: fields.allowMaybe.default(true),
    hideVotes: fields.hideVotes.default(false),
    deadline: fields.deadline.optional(),
    options: fields.options,
  })
  .refine((x) => optionsFit(x.kind, x.options), { message: 'Terminfindung braucht Termine, eine Auswahl braucht Texte.', path: ['options'] });

export const updatePollInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().positive(),
  /** Suggestions: existing ones keep their id (remain answers), new ones get a new id; missing ones are omitted together with answers */
  patch: patchOf({
    title: fields.title,
    description: fields.description,
    multiple: fields.multiple,
    allowMaybe: fields.allowMaybe,
    hideVotes: fields.hideVotes,
    deadline: fields.deadline,
    options: fields.options,
  }),
});

/** Answer of a person: yes/maybe/no per proposal (for `choice`: only `yes` for chosen) */
export const votePollInput = z.object({
  opId: opIdSchema,
  answers: z.record(uuidSchema, z.enum(POLL_ANSWERS)),
  comment: z.string().trim().max(500).nullable().optional(),
});

/** Close with result; optionally create as an event when events are found (tool “Termine” must be on) */
export const closePollInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().positive(),
  resultOptionId: uuidSchema.nullable(),
  createEvent: z.object({ id: uuidSchema, title: z.string().trim().min(1).max(200) }).nullable().optional(),
});
export const reopenPollInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().positive() });

export interface PollOptionDto {
  id: string;
  label: string | null;
  when: EventWhen | null;
  /** Counter – empty (zero) as long as the answers are hidden */
  yes: number | null;
  maybe: number | null;
  no: number | null;
}
export interface PollVoteDto {
  /** Account of the person – zero for answers via the voting link (ADR 0308) */
  userId: string | null;
  /** Unique key (account or link response) */
  key: string;
  /** freely chosen name for answers via the link */
  name?: string;
  answers: Record<string, PollAnswer>;
  comment: string | null;
  updatedAt: string;
}
export interface PollDto {
  id: string;
  projectId: string;
  areaId: string | null;
  kind: PollKind;
  title: string;
  description: string | null;
  multiple: boolean;
  allowMaybe: boolean;
  hideVotes: boolean;
  deadline: string | null;
  state: PollState;
  resultOptionId: string | null;
  eventId: string | null;
  createdBy: string | null;
  createdAt: string;
  closedAt: string | null;
  version: number;
  options: PollOptionDto[];
  /** Answers of others – empty, as long as hidden */
  votes: PollVoteDto[];
  /** Your own answer (always visible) */
  mine: PollVoteDto | null;
  /** Number of people who responded (always visible) */
  voters: number;
  /** may I change, close, delete, */
  manage: boolean;
  /** May I (still) vote */
  canVote: boolean;
  /** 0.301 (ADR 0308): Voting link – only for those who manage (otherwise zero) */
  link: string | null;
}
export interface PollsDto {
  items: PollDto[];
  /** may I start */
  canCreate: boolean;
}

/* ---------- 0.301 (ADR 0308): vote without account via a link ---------- */

/** Turn on or off link; `renew` creates a new link (the old one no longer applies) */
export const pollLinkInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().positive(), on: z.boolean(), renew: z.boolean().optional() });

export const POLL_LINK_VOTES_MAX = 1000;
/** Answer via the link: Name; to change the id received the first time and the secret */
export const publicPollVoteInput = z.object({
  name: z.string().trim().min(1, 'Bitte deinen Namen angeben').max(80),
  answers: z.record(uuidSchema, z.enum(POLL_ANSWERS)),
  comment: z.string().trim().max(500).nullable().optional(),
  voteId: uuidSchema.optional(),
  secret: z.string().min(20).max(100).optional(),
  /** Honeypot – remains empty in people */
  website: z.string().max(200).optional(),
});
export const publicPollMeInput = z.object({ voteId: uuidSchema, secret: z.string().min(20).max(100) });

/** Public view: no names of others, counters only if not hidden */
export interface PublicPollDto {
  title: string;
  description: string | null;
  kind: PollKind;
  multiple: boolean;
  allowMaybe: boolean;
  deadline: string | null;
  state: PollState;
  resultOptionId: string | null;
  options: PollOptionDto[];
  voters: number;
  canVote: boolean;
  instanceName: string;
  brand?: import('./administration.js').PublicBrandDto;
}
export interface PublicPollMineDto {
  voteId: string;
  name: string;
  answers: Record<string, PollAnswer>;
  comment: string | null;
}
export interface PublicPollVoteResultDto {
  poll: PublicPollDto;
  /** zero = Response withdrawn */
  mine: PublicPollMineDto | null;
  /** only on first save – the browser keeps it to change the response later */
  secret?: string;
}
