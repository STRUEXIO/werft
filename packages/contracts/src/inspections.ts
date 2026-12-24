import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/**
 * ADR 0339: on-site inspection protocols (acceptance, handover, vehicle intake, commissioning, set-up check). Points with
 * state, note and photos; signed on the device by the parties; afterwards unchangeable, stored as a PDF in the files
 * tool and – on request – defects become tasks with their photos. Lives in the files tool and inherits the folder's area.
 */
export const INSPECTION_ITEM_STATES = ['ok', 'defect', 'na'] as const;
export type InspectionItemState = (typeof INSPECTION_ITEM_STATES)[number];

const localId = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);
export const inspectionItemSchema = z
  .object({
    id: localId,
    text: z.string().trim().min(1).max(300),
    state: z.enum(INSPECTION_ITEM_STATES).nullable().default(null),
    note: z.string().max(2000).default(''),
    photos: z.array(uuidSchema).max(12).default([]),
  })
  .strict();
export const inspectionSectionSchema = z.object({ id: localId, title: z.string().trim().min(1).max(120), items: z.array(inspectionItemSchema).max(80) }).strict();
export const inspectionPartySchema = z.object({ id: localId, role: z.string().trim().min(1).max(60), name: z.string().trim().max(120).default('') }).strict();
export type InspectionItem = z.infer<typeof inspectionItemSchema>;
export type InspectionSection = z.infer<typeof inspectionSectionSchema>;
export type InspectionParty = z.infer<typeof inspectionPartySchema>;

/** Built-in starting points; everything stays editable in the draft */
export const INSPECTION_TEMPLATES = ['empty', 'construction', 'apartment', 'vehicle', 'commissioning', 'event', 'garden'] as const;
export type InspectionTemplate = (typeof INSPECTION_TEMPLATES)[number];

const sectionsInput = z.array(inspectionSectionSchema).max(40);
export const createInspectionInput = z
  .object({
    opId: opIdSchema,
    id: uuidSchema.optional(),
    title: z.string().trim().min(1).max(200),
    template: z.enum(INSPECTION_TEMPLATES).default('empty'),
    folderId: uuidSchema.nullable().default(null),
  })
  .strict();
export const updateInspectionInput = z
  .object({
    opId: opIdSchema,
    expectedVersion: z.number().int().positive(),
    patch: patchOf({
      title: z.string().trim().min(1).max(200),
      place: z.string().trim().max(200),
      date: daySchema,
      notes: z.string().max(4000),
      sections: sectionsInput,
      parties: z.array(inspectionPartySchema).min(1).max(6),
    }),
  })
  .strict();
/** a signature drawn on the device: PNG as data URL, at most ~300 KB */
export const signInspectionInput = z
  .object({
    opId: opIdSchema,
    expectedVersion: z.number().int().positive(),
    signatures: z
      .array(z.object({ partyId: localId, image: z.string().regex(/^data:image\/png;base64,[A-Za-z0-9+/=]+$/).max(400_000) }).strict())
      .min(1)
      .max(6),
    /** defects become tasks in this list (with their photos) – null: none */
    defectListId: uuidSchema.nullable().default(null),
  })
  .strict();
export const removeInspectionInput = z.object({ opId: opIdSchema }).strict();

export interface InspectionPhotoDto {
  id: string;
  width: number;
  height: number;
}
export interface InspectionDto {
  id: string;
  projectId: string;
  areaId: string | null;
  folderId: string | null;
  title: string;
  template: InspectionTemplate;
  place: string;
  date: string | null;
  notes: string;
  sections: InspectionSection[];
  parties: InspectionParty[];
  photos: InspectionPhotoDto[];
  state: 'draft' | 'signed';
  signatures: { partyId: string; role: string; name: string; signedAt: string }[];
  /** the PDF in the files tool once signed */
  fileId: string | null;
  /** tasks created from defects */
  taskIds: string[];
  counts: { ok: number; defect: number; na: number; open: number };
  createdBy: string | null;
  createdAt: string;
  updatedAt: string;
  signedAt: string | null;
  version: number;
}
