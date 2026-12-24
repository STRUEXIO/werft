import { z } from 'zod';
import type { GuestAccess, ShareKind } from '@werft/domain';
import { opIdSchema } from './common.js';

/**
 * Projektinsel W10: „Externe Zugriffe“ – eine Übersicht über die bestehenden Berechtigungsquellen (Gastzugänge,
 * Gast-Einladungen, Freigabelinks, Kalender-Abos). Keine eigene Rechteverwaltung: jede Zeile verweist auf ihre Quelle,
 * jede Aktion nutzt deren Regeln. Nie Passwörter oder vollständige Zugangstoken.
 */
export const EXTERNAL_TYPES = ['guest', 'invitation', 'link', 'projectlink', 'feed', 'webhook'] as const;
export type ExternalType = (typeof EXTERNAL_TYPES)[number];
export const EXTERNAL_STATES = ['active', 'expired', 'locked', 'ended', 'open', 'revoked'] as const;
export type ExternalState = (typeof EXTERNAL_STATES)[number];

export interface ExternalAccessDto {
  /** Present only when the viewer can read the target; never exposes a public token. */
  targetId?: string | null;
  targetTitle?: string | null;
  /** stabile Kennung der Quelle (z. B. `guest:<projekt>:<person>`) */
  id: string;
  type: ExternalType;
  state: ExternalState;
  workspace: { id: string; name: string };
  project: { id: string; name: string } | null;
  /** Person bzw. Empfänger (Link: „Person mit diesem Link“) */
  who: string;
  email: string | null;
  /** Umfang in Worten: „Ganzes Projekt“, „2 Bereiche“, „Seite „Ablauf““ … */
  scope: string;
  /** Ansehen, Kommentieren, Bearbeiten; Link: view/edit */
  access: GuestAccess | null;
  /** zusätzliche Einschränkungen („nur zugewiesene Aufgaben“, „Passwort“) */
  limits: string[];
  /** Ende des Zugangs (Tag) bzw. der Einladung (Zeitpunkt); null = unbefristet */
  until: string | null;
  createdAt: string | null;
  createdBy: string | null;
  /** nur mit belastbaren Daten; sonst null = „nicht erfasst“ */
  lastUsedAt: string | null;
  kind?: ShareKind;
}

export interface ExternalLockDto {
  by: string | null;
  at: string;
  reason: string;
}

export interface ExternalProjectDto {
  id: string;
  name: string;
  workspaceId: string;
  lock: ExternalLockDto | null;
}

export interface ExternalAccessListDto {
  items: ExternalAccessDto[];
  /** Projekte, für die die anfragende Person sperren/verwalten darf */
  projects: ExternalProjectDto[];
  workspaces: { id: string; name: string }[];
  /** ausdrücklich nicht erfasste Wege mit ihrem Verwaltungsort */
  excluded: string[];
}

/** Vorschau der Notfallsperre: was betroffen ist */
export interface ExternalLockPreviewDto {
  guests: number;
  invitations: number;
  links: number;
  feeds: number;
  locked: boolean;
}

export interface ExternalLockResultDto extends ExternalLockPreviewDto {
  /** vollständig = alle Teile wirksam; sonst die Teile, die nicht geklappt haben */
  complete: boolean;
  failed: string[];
}

export const externalLockInput = z.object({ opId: opIdSchema, reason: z.string().trim().min(3, 'Bitte einen Grund angeben.').max(500) });
export const externalUnlockInput = z.object({ opId: opIdSchema });
export const externalRevokeInput = z.object({ opId: opIdSchema, id: z.string().min(3).max(200) });
