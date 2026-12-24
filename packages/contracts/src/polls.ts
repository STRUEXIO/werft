import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';
import { eventWhenSchema, type EventWhen } from './schedule.js';

/* ---------- Abstimmungen und Terminfindung (ADR 0307) ---------- */

/**
 * Zwei Arten: `dates` – Terminvorschläge, je Vorschlag Ja / Vielleicht (abschaltbar) / Nein; `choice` – Antworten zur
 * Wahl, eine oder mehrere. Abstimmen dürfen alle, die die Abstimmung sehen (auch Gäste, wenn das Werkzeug für sie
 * freigegeben ist); anlegen Leitung und Mitglieder mit „Bearbeiten“; ändern, schließen, löschen die anlegende Person
 * und die Leitung. `hideVotes`: Antworten anderer erst nach dem Schließen (die Leitung und die anlegende Person sehen sie).
 */
export const POLL_KINDS = ['dates', 'choice'] as const;
export type PollKind = (typeof POLL_KINDS)[number];
export const POLL_STATES = ['open', 'closed'] as const;
export type PollState = (typeof POLL_STATES)[number];
export const POLL_ANSWERS = ['yes', 'maybe', 'no'] as const;
export type PollAnswer = (typeof POLL_ANSWERS)[number];
export const POLL_OPTIONS_MAX = 30;

/** Ein Vorschlag: Text (Auswahl) oder Termin (ganztägig oder mit Uhrzeit, ohne Serie) */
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
  /** Vorschläge: bestehende behalten ihre id (Antworten bleiben), neue bekommen eine neue id; fehlende entfallen samt Antworten */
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

/** Antwort einer Person: je Vorschlag Ja/Vielleicht/Nein (bei `choice`: nur `yes` für gewählte) */
export const votePollInput = z.object({
  opId: opIdSchema,
  answers: z.record(uuidSchema, z.enum(POLL_ANSWERS)),
  comment: z.string().trim().max(500).nullable().optional(),
});

/** Schließen mit Ergebnis; bei Terminfindung optional gleich als Termin anlegen (Werkzeug „Termine“ muss an sein) */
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
  /** Zähler – leer (null), solange die Antworten verborgen sind */
  yes: number | null;
  maybe: number | null;
  no: number | null;
}
export interface PollVoteDto {
  /** Konto der Person – null bei Antworten über den Abstimmungslink (ADR 0308) */
  userId: string | null;
  /** eindeutiger Schlüssel (Konto oder Link-Antwort) */
  key: string;
  /** frei gewählter Name bei Antworten über den Link */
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
  /** Antworten anderer – leer, solange verborgen */
  votes: PollVoteDto[];
  /** die eigene Antwort (immer sichtbar) */
  mine: PollVoteDto | null;
  /** Anzahl Personen, die geantwortet haben (immer sichtbar) */
  voters: number;
  /** darf ich ändern, schließen, löschen */
  manage: boolean;
  /** darf ich (noch) abstimmen */
  canVote: boolean;
  /** 0.301 (ADR 0308): Abstimmungslink – nur für die, die verwalten (sonst null) */
  link: string | null;
}
export interface PollsDto {
  items: PollDto[];
  /** darf ich anlegen */
  canCreate: boolean;
}

/* ---------- 0.301 (ADR 0308): abstimmen ohne Konto über einen Link ---------- */

/** Link an- oder ausschalten; `renew` erzeugt einen neuen Link (der alte gilt nicht mehr) */
export const pollLinkInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().positive(), on: z.boolean(), renew: z.boolean().optional() });

export const POLL_LINK_VOTES_MAX = 1000;
/** Antwort über den Link: Name; zum Ändern die beim ersten Mal erhaltene id und das Geheimnis */
export const publicPollVoteInput = z.object({
  name: z.string().trim().min(1, 'Bitte deinen Namen angeben').max(80),
  answers: z.record(uuidSchema, z.enum(POLL_ANSWERS)),
  comment: z.string().trim().max(500).nullable().optional(),
  voteId: uuidSchema.optional(),
  secret: z.string().min(20).max(100).optional(),
  /** Honigtopf – bleibt bei Menschen leer */
  website: z.string().max(200).optional(),
});
export const publicPollMeInput = z.object({ voteId: uuidSchema, secret: z.string().min(20).max(100) });

/** Öffentliche Sicht: keine Namen anderer, Zähler nur wenn nicht verborgen */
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
  /** null = Antwort zurückgezogen */
  mine: PublicPollMineDto | null;
  /** nur beim ersten Speichern – der Browser bewahrt es auf, um die Antwort später zu ändern */
  secret?: string;
}
