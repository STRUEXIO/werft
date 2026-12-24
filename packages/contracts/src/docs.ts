import { z } from 'zod';
import { COMMENT_MAX, descriptionText, SYMBOL_IDS, validDescription, type DescriptionNode, type SymbolId } from '@werft/domain';

/** ADR 0230: Notizkommentar wie an Aufgaben formatiert – gültiges Dokument, ohne Bilder, nicht zu lang */
const validCommentDoc = (doc: unknown): boolean => {
  if (!validDescription(doc)) return false;
  const noImage = (n: DescriptionNode): boolean => n.type !== 'image' && (n.content ?? []).every(noImage);
  return noImage(doc as DescriptionNode) && descriptionText(doc as DescriptionNode).length <= COMMENT_MAX;
};
const bodyDoc = z.custom<DescriptionNode>(validCommentDoc, 'Ungültiges Dokument').nullable().optional();
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- Paket P12: Notizen und Dokumente ---------- */

export interface PageDto {
  id: string;
  projectId: string;
  parentId: string | null;
  title: string;
  noteDate: string | null;
  tags: string[];
  position: string;
  createdBy: string | null;
  createdAt: string;
  updatedBy: string | null;
  /** P22: zuletzt über einen Freigabelink bearbeitet – Name, den die Person angegeben hat */
  updatedByLink: string | null;
  updatedAt: string;
  /** im Papierkorb seit … */
  archivedAt: string | null;
  /** Bereich (P14) – nur für Seiten der obersten Ebene, Unterseiten gehören zu ihrer Ober-Seite */
  areaId: string | null;
  version: number;
  /** ADR 0136: optionale Wissenspflege – fachlich verantwortlich, zuletzt geprüft, nächste Prüfung */
  reviewOwnerId: string | null;
  reviewedOn: string | null;
  reviewDue: string | null;
  /** 0.291 (ADR 0297): optional symbol and colour in the page tree */
  icon: SymbolId | null;
  color: string | null;
}

/** ADR 0136: Seiten, die auf diese Seite verweisen (nur sichtbare) */
export interface PageBacklinkDto {
  id: string;
  title: string;
  path: string[];
}

/** Eine Seite mit Mitschreibenden und offenen Kommentaren (für den Kopf der Seite) */
export interface PageDetailDto extends PageDto {
  contributors: string[];
  openComments: number;
}

export interface PageVersionDto {
  id: string;
  number: number;
  kind: 'auto' | 'manual' | 'restore';
  label: string | null;
  authors: string[];
  createdBy: string | null;
  createdAt: string;
}

export interface PageVersionDetailDto extends PageVersionDto {
  html: string;
  text: string;
  /** aktueller Text zum Vergleich */
  currentText: string;
}

export interface PageCommentDto {
  id: string;
  pageId: string;
  threadId: string;
  authorId: string | null;
  body: string;
  /** ADR 0230: formatierter Text; fehlt bei älteren Kommentaren und bei Antworten per Mail */
  bodyDoc?: DescriptionNode | null;
  quote: string | null;
  resolvedAt: string | null;
  resolvedBy: string | null;
  createdAt: string;
  editedAt: string | null;
  version: number;
}

const title = z.string().trim().min(1).max(200);
const minutePoint = z.string().trim().min(1).max(2000);
/** ADR 0313: what the person took over from the AI minutes preview */
export const minutesSchema = z.object({ discussed: z.array(minutePoint).max(80), decisions: z.array(minutePoint).max(40), tasks: z.array(minutePoint).max(60), open: z.array(minutePoint).max(30) }).strict();
export type MinutesContent = z.infer<typeof minutesSchema>;
export const pageTagsSchema = z.array(z.string().trim().min(1).max(50)).max(12).transform(tags => [...new Map(tags.map(tag => [tag.toLocaleLowerCase('de'), tag])).values()]);
export const pageMetadataSchema = z.object({ noteDate: daySchema.nullable(), tags: pageTagsSchema });
export const createPageInput = z.object({ opId: opIdSchema, /** vom Browser erzeugt: die Seite lässt sich sofort öffnen */ id: uuidSchema.optional(), title: title.optional(), parentId: uuidSchema.nullable().optional(), afterId: uuidSchema.optional(), areaId: uuidSchema.nullable().optional(), noteDate: daySchema.nullable().optional(), tags: pageTagsSchema.optional(), template: z.enum(['meeting', 'decision']).optional(), /** ADR 0226: Protokoll zu einem Termin (Besprechungsvorlage, Ablauf als Überschriften, Verknüpfung) */ eventId: uuidSchema.optional(), /** ADR 0313: minutes taken over from the AI preview – fills the sections of the meeting template (only with eventId) */ minutes: minutesSchema.optional(), /** ADR 0325: plain text content (paragraphs, „- “ lists), e.g. a note suggested by the AI */ text: z.string().max(20000).optional() }).refine((x) => !x.minutes || !!x.eventId, { message: 'Protokollinhalte nur zu einem Termin', path: ['minutes'] }).refine((x) => !x.text || (!x.template && !x.eventId), { message: 'Text nur ohne Vorlage', path: ['text'] });
export const updatePageInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf({ title, noteDate: daySchema.nullable(), tags: pageTagsSchema, icon: z.enum(SYMBOL_IDS).nullable(), color: z.string().regex(/^#[0-9a-f]{6}$/i).nullable() }) });
export const movePageInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  parentId: uuidSchema.nullable(),
  afterId: uuidSchema.nullable().optional(),
  beforeId: uuidSchema.nullable().optional(),
});
export const saveVersionInput = z.object({ opId: opIdSchema, label: z.string().trim().max(120).optional() });
export const createPageCommentInput = z.object({
  opId: opIdSchema,
  /** vom Browser erzeugt, damit die Markierung im Text sofort (auch offline) gesetzt werden kann */
  id: uuidSchema,
  threadId: uuidSchema.optional(),
  body: z.string().trim().min(1).max(COMMENT_MAX),
  bodyDoc,
  quote: z.string().max(500).optional(),
});
export const updatePageCommentInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ body: z.string().trim().min(1).max(COMMENT_MAX), bodyDoc: z.custom<DescriptionNode>(validCommentDoc, 'Ungültiges Dokument').nullable(), resolved: z.boolean() }),
});

/** Gemeinsames Schreiben über den WebSocket (Muster aus KaBa 0.48) */
export type CollabClientMessage =
  | { type: 'y-join'; pageId: string; docId: string | null; sv: string | null }
  | { type: 'y-leave'; pageId: string }
  | { type: 'y-update'; pageId: string; update: string; seq: number }
  | { type: 'y-awareness'; pageId: string; update: string }
  | { type: 'y-flush'; pageId: string };

export type CollabServerMessage =
  | { type: 'y-joined'; pageId: string; docId: string; update: string; fresh: boolean; awareness: string | null }
  | { type: 'y-update'; pageId: string; update: string }
  | { type: 'y-awareness'; pageId: string; update: string }
  | { type: 'y-saved'; pageId: string; seq: number }
  | { type: 'y-reset'; pageId: string }
  | { type: 'y-error'; pageId: string; message: string; fatal: boolean };

/** Projektinsel W11: „Als Aufgabe“ aus markiertem Text – Textstand wird als Beschreibung festgehalten */
export const pageTaskInput = z.object({ opId: opIdSchema, title: z.string().trim().min(1).max(500), listId: uuidSchema.optional(), safeList: z.boolean().optional(), quote: z.string().max(5000).optional() });

/** ADR 0136: Wissenspflege einer Seite (alle Angaben optional) */
export const pageReviewInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  patch: patchOf({ ownerId: z.string().min(1).max(64).nullable(), reviewedOn: daySchema.nullable(), reviewDue: daySchema.nullable() }),
});
/** ADR 0136: wählbare Startseite der Notizen */
export const docsHomeInput = z.object({ opId: opIdSchema, pageId: uuidSchema.nullable() });

/**
 * ADR 0141 (Briefing Paket F, Teil 3): eine Seite mit Unterseiten in ein anderes Projekt derselben Arbeitsgruppe
 * verschieben – mit Vorschau (`dryRun`), Plan-Schlüssel und ausdrücklicher Bestätigung, wenn etwas verloren geht.
 */
export const transferPagesInput = z.object({
  opId: opIdSchema,
  targetProjectId: uuidSchema,
  /** Ober-Seite im Ziel; null/fehlt = oberste Ebene */
  targetParentId: uuidSchema.nullable().optional(),
  allowWider: z.boolean().optional(),
  allowLoss: z.boolean().optional(),
  expectedPlan: z.string().max(80).optional(),
  dryRun: z.boolean().optional(),
});
export type TransferPagesInput = z.infer<typeof transferPagesInput>;

export interface PageTransferPreviewDto {
  /** Seiten, die mitgehen (Baum, Tiefe ab 0) */
  pages: { id: string; title: string; depth: number }[];
  /** nicht verschiebbar – nichts wird verschoben, solange es Einträge gibt */
  blocked: { id: string; title: string; reason: 'approval' | 'hidden' }[];
  planKey: string;
  /** Ziel ist offener als die Quelle (vertraulicher Bereich → allgemeiner) */
  wider: boolean;
  /** was mitgeht */
  carried: { pages: number; images: number; comments: number; versions: number };
  /** was nicht mitkommt bzw. nicht mehr funktioniert – nie still */
  lost: {
    /** Verweise auf Seiten, die hier bleiben (Titel) */
    pageLinksOut: string[];
    /** Seiten, die hier bleiben und auf verschobene Seiten verweisen */
    pageLinksIn: number;
    /** eingebettete Inhalte dieses Projekts (Aufgaben, Termine …) */
    embeds: number;
    /** Links auf Aufgaben und Inhalte dieses Projekts im Text */
    contentLinks: number;
    /** Verknüpfungen, Anheftungen, Freigabelinks (werden beendet), Bezüge in Gesprächen */
    relations: number;
    pins: number;
    shares: number;
    talkRefs: number;
    /** Verantwortliche der Wissenspflege ohne Zugang im Ziel */
    reviewers: string[];
  };
  /** die Startseite der Notizen geht mit – hier gibt es danach keine */
  home: boolean;
  /** N01: so viele Personen sehen die Seiten im Ziel, die sie vorher nicht gesehen haben (Namen nie) */
  newReaders: number;
  /** N02: es geht etwas verloren – Ausführung nur mit `allowLoss` (eine Definition für Server und Oberfläche) */
  confirmLoss: boolean;
}

export interface PageTransferResultDto {
  moved: number;
  rootId: string;
}
