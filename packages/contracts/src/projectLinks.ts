import { z } from 'zod';
import type { GuestAccess, GuestChoice } from '@werft/domain';
import { opIdSchema, patchOf } from './common.js';
import { guestAccessSchema, linkToolsSchema } from './guests.js';
import { uuidSchema } from './common.js';
import { daySchema } from './projects.js';

/**
 * Abnahme 0.58 N01: ganzes Projekt per Link (ADR 0055). Wer den Link öffnet, gibt einen Anzeigenamen an und bekommt
 * ein leichtes Linkgast-Konto (ohne E-Mail, ohne Passwort), das an diesen Link gebunden ist und wie ein Projektgast
 * mit „ganzem Projekt“ arbeitet – mit derselben Rechteprüfung. Kein Workspace-Zugang, keine weiteren Projekte.
 */
const passwordSchema = z.string().min(4, 'Mindestens 4 Zeichen').max(200);

export const createProjectLinkInput = z.object({
  opId: opIdSchema,
  label: z.string().trim().max(80).default(''),
  access: guestAccessSchema,
  /** letzter gültiger Tag (einschließlich); null = ohne Ablauf */
  expiresOn: daySchema.nullable().default(null),
  password: passwordSchema.nullable().default(null),
  /** ADR 0235: ganzes Projekt (Vorgabe) oder nur diese Bereiche samt Unterbereichen */
  wholeProject: z.boolean().default(true),
  areaIds: z.array(uuidSchema).max(20).default([]),
  /** ADR 0235: freigegebene Werkzeuge – null = alle, leer = nur Aufgaben */
  tools: linkToolsSchema.default(null),
}).refine((x) => x.wholeProject || x.areaIds.length > 0, { message: 'Bitte das ganze Projekt oder mindestens einen Bereich wählen.', path: ['areaIds'] });
export type CreateProjectLinkInput = z.infer<typeof createProjectLinkInput>;

export const updateProjectLinkInput = z.object({
  opId: opIdSchema,
  expectedVersion: z.number().int().positive(),
  patch: patchOf({ label: z.string().trim().max(80), access: guestAccessSchema, expiresOn: daySchema.nullable(), password: passwordSchema.nullable(), wholeProject: z.boolean(), areaIds: z.array(uuidSchema).max(20), tools: linkToolsSchema }),
});
export type UpdateProjectLinkInput = z.infer<typeof updateProjectLinkInput>;

export interface ProjectLinkGuestDto {
  userId: string;
  /** selbst angegeben */
  name: string;
  /** false = ruht (Sperre, Ablauf) */
  active: boolean;
  joinedAt: string;
}

export interface ProjectLinkDto {
  id: string;
  label: string;
  access: GuestAccess;
  /** ADR 0235: Umfang – ganzes Projekt oder Bereiche; Werkzeuge (null = alle) */
  wholeProject: boolean;
  areaIds: string[];
  tools: GuestChoice[] | null;
  /** nur für Projektleitung (zum erneuten Kopieren); null nach Widerruf */
  url: string | null;
  expiresOn: string | null;
  expired: boolean;
  hasPassword: boolean;
  createdBy: string | null;
  createdByName: string | null;
  createdAt: string;
  revokedAt: string | null;
  lastUsedAt: string | null;
  guests: ProjectLinkGuestDto[];
  version: number;
}

/** Öffentliche Sicht vor dem Beitreten – nur das Nötigste */
export interface PublicProjectLinkDto {
  project: string;
  brand?: import('./administration.js').PublicBrandDto;
  label: string;
  access: GuestAccess;
  expiresOn: string | null;
  hasPassword: boolean;
  /** zugeschaltete Werkzeuge (Namen für die Zusammenfassung) */
  tools: string[];
  /** schon angemeldet: als Linkgast dieses Links (weiter) oder mit einem Konto (Hinweis) */
  signedIn: null | { name: string; linkGuest: boolean; member: boolean; projectId: string | null };
}

export const joinProjectLinkInput = z.object({
  name: z.string().trim().min(1, 'Bitte einen Namen angeben').max(40),
  password: z.string().max(200).optional(),
});

export interface JoinProjectLinkResultDto {
  projectId: string;
  workspaceId: string;
}
