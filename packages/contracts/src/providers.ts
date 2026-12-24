import { z } from 'zod';
import { opIdSchema, patchOf, uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/* ---------- ADR 0348: service provider directory of a workspace ---------- */

const fields = {
  name: z.string().trim().min(1, 'Bitte einen Namen angeben').max(200),
  trade: z.string().trim().max(80),
  contactName: z.string().trim().max(200),
  email: z.union([z.literal(''), z.string().trim().toLowerCase().email('Bitte eine gültige E-Mail-Adresse').max(254)]),
  phone: z.string().trim().max(60),
  website: z.string().trim().max(300),
  address: z.string().trim().max(500),
  notes: z.string().trim().max(5000),
  contractUntil: daySchema.nullable(),
  contractNote: z.string().trim().max(1000),
  /** small logo (browser scales to at most 320 px, keeps the shape) */
  logo: z
    .string()
    .max(90_000)
    .regex(/^data:image\/(png|jpeg|webp);base64,[A-Za-z0-9+/]+=*$/)
    .nullable(),
};
export const createProviderInput = z.object({ opId: opIdSchema, id: uuidSchema.optional(), ...fields, trade: fields.trade.default(''), contactName: fields.contactName.default(''), email: fields.email.default(''), phone: fields.phone.default(''), website: fields.website.default(''), address: fields.address.default(''), notes: fields.notes.default(''), contractUntil: fields.contractUntil.default(null), contractNote: fields.contractNote.default(''), logo: fields.logo.default(null) });
export const updateProviderInput = z.object({ opId: opIdSchema, expectedVersion: z.number().int().nonnegative(), patch: patchOf({ ...fields, archived: z.boolean() }) });
/** An experience after a job: stars and a sentence, with the project it was about */
export const providerExperienceInput = z.object({ opId: opIdSchema, rating: z.number().int().min(1).max(5), text: z.string().trim().max(1000).default(''), projectId: uuidSchema.nullable().optional() });
export const removeProviderInput = z.object({ opId: opIdSchema });

export interface ProviderExperience {
  id: string;
  at: string;
  rating: number;
  text: string;
  projectName: string | null;
  authorName: string | null;
}
export interface ProviderDto {
  id: string;
  workspaceId: string;
  name: string;
  trade: string;
  contactName: string;
  email: string;
  phone: string;
  website: string;
  address: string;
  notes: string;
  contractUntil: string | null;
  contractNote: string;
  /** URL of the logo (null without one) */
  logoUrl: string | null;
  /** average of the experiences (null without any) */
  rating: number | null;
  experiences: ProviderExperience[];
  archived: boolean;
  createdAt: string;
  updatedAt: string;
  version: number;
}
/** What a project sees: enough to name, suggest and take over as a contact */
export interface ProviderBriefDto {
  id: string;
  name: string;
  trade: string;
  contactName: string;
  email: string;
  phone: string;
  rating: number | null;
}

/** Result of a table or vCard import into the directory */
export interface ProviderImportDto {
  imported: number;
  skipped: string[];
  warnings: string[];
  items: ProviderDto[];
}

/** Access of a provider's people in projects (from linked project contacts, matched by e-mail) – only projects the
 *  asking person leads */
export interface ProviderAccessDto {
  projectId: string;
  projectName: string;
  contactName: string;
  state: 'guest' | 'invited';
  access: 'view' | 'comment' | 'execute' | 'edit';
  until: string | null;
}
