import { z } from 'zod';
import { SYMBOL_IDS, type SymbolId } from '@werft/domain';
import { opIdSchema, patchOf, uuidSchema } from './common.js';

/* ---------- Paket P14: Bereiche und Teams ---------- */

export const AREA_ROLES = ['lead', 'member'] as const;
export type AreaRole = (typeof AREA_ROLES)[number];
/** Bis zu drei Ebenen (Bereich › Unterbereich › Unterbereich) */
export const AREA_MAX_DEPTH = 3;

export interface AreaMemberDto {
  userId: string;
  role: AreaRole;
}

/**
 * Sichtbarkeit (P15): `project` = alle im Projekt; `team` = nur das Team des Bereichs, die Teams übergeordneter
 * Bereiche und die Projektleitung. Unterbereiche eines verborgenen Bereichs sind mit verborgen.
 */
export const AREA_VISIBILITIES = ['project', 'team'] as const;
/**
 * ADR 0210: `private` = nur die Person, die ihn angelegt hat – auch nicht die Projektleitung. Entsteht nur beim
 * Anlegen (`private: true`) und lässt sich nicht umschalten; höchstens einer je Person und Projekt, nur oberste Ebene.
 */
export type AreaVisibility = (typeof AREA_VISIBILITIES)[number] | 'private';

/**
 * Bereich in einem Projekt. Inhalte (Listen, Ordner, Seiten, Themen) tragen `areaId`; ohne = „Allgemein“.
 */
export interface AreaDto {
  icon?: SymbolId | null;
  id: string;
  projectId: string;
  parentId: string | null;
  name: string;
  color: string | null;
  position: string;
  visibility: AreaVisibility;
  /** ADR 0210: nur bei privaten Bereichen (und nur für die besitzende Person sichtbar) */
  ownerId?: string | null;
  members: AreaMemberDto[];
  version: number;
}

const name = z.string().trim().min(1).max(80);
const color = z
  .string()
  .regex(/^#[0-9a-f]{6}$/i)
  .nullable();

export const createAreaInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, id: uuidSchema.optional(), name, icon: z.enum(SYMBOL_IDS).nullable().optional(), parentId: uuidSchema.nullable().optional(), color: color.optional(), private: z.boolean().optional() }))();
export const updateAreaInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf({ name, color, icon: z.enum(SYMBOL_IDS).nullable(), visibility: z.enum(AREA_VISIBILITIES) }) }))();
export const moveAreaInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().nonnegative(),
  parentId: uuidSchema.nullable(),
  beforeId: z.union([uuidSchema, z.literal('allgemein')]).nullable().optional(),
}))();
export const areaMemberInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, role: z.enum(AREA_ROLES) }))();
/** Inhalt einem Bereich zuordnen (null = Allgemein) */
export const assignAreaInput = /* @__PURE__ */ (() => z.object({ opId: opIdSchema, areaId: uuidSchema.nullable() }))();

/** Versioned subtree movement; parentId is used when restoring a previous location. */
export const moveContentAreaInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema, expectedVersion: z.number().int().positive(), sourceAreaId: uuidSchema.nullable(), areaId: uuidSchema.nullable(),
  parentId: uuidSchema.nullable().optional(),
}).strict())();
export const moveFileAreaInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema, expectedVersion: z.number().int().positive(), sourceAreaId: uuidSchema.nullable(), areaId: uuidSchema.nullable(),
  folderId: uuidSchema.nullable(),
  createFolder: z.object({ name: z.string().trim().min(1).max(255) }).strict().optional(),
}).strict())();

export const moveBusinessAreaInput = /* @__PURE__ */ (() => z.object({
  opId: opIdSchema, expectedVersion: z.number().int().positive(), sourceAreaId: uuidSchema.nullable(), areaId: uuidSchema.nullable(),
}).strict())();
export const moveEventAreaInput = /* @__PURE__ */ (() => moveBusinessAreaInput.extend({
  scope: z.enum(['one', 'following']),
  targetAreas: z.array(z.object({ id: uuidSchema, areaId: uuidSchema.nullable() }).strict()).min(1).max(1000).optional(),
  expectedEvents: z.array(z.object({ id: uuidSchema, version: z.number().int().positive(), areaId: uuidSchema.nullable() }).strict()).min(1).max(1000),
}).strict())();
export const moveIntakeAreaInput = /* @__PURE__ */ (() => moveBusinessAreaInput.extend({ assigneeId: z.string().min(1).max(100).nullable().optional() }).strict())();
export interface BusinessAreaMoveResult { items: { id: string; version: number; areaId: string | null }[] }
