import type { PublicBrandDto } from '@werft/contracts';
import { db } from '../../platform/db/index.js';
import { getProject } from '../projects/repository.js';
import { brandingDto } from './service.js';

/**
 * Gestaltung für Gastseiten (Freigabelink, Projektlink, Formular, Statusseite): wirksame Farbe und Logos des
 * Projekts – mit derselben Vererbung wie in der App (Projekt → Team → Arbeitsgruppe → Instanz → Werft). Keine Namen,
 * keine IDs, keine Herkunftsangaben.
 */
export async function publicBrand(projectId: string): Promise<PublicBrandDto> {
  const p = await getProject(db, projectId);
  if (!p) return { color: null, logo: null, logoDark: null };
  const d = await brandingDto({ key: `project:${projectId}`, workspaceId: p.workspaceId, projectId });
  return { color: d.effective.color ?? null, logo: d.effective.logo ?? null, logoDark: d.effective.logoDark ?? null };
}

/**
 * ADR 0217: Gestaltung einer E-Mail – Projekt (mit Vererbung Projekt → Team → Arbeitsgruppe → Instanz), sonst
 * Arbeitsgruppe (→ Instanz), sonst Instanz. Fehlt alles, gilt der Werft-Standard.
 */
export async function mailBrand(scope: { projectId?: string | null; workspaceId?: string | null }): Promise<PublicBrandDto> {
  if (scope.projectId) return publicBrand(scope.projectId);
  if (scope.workspaceId) {
    const d = await brandingDto({ key: `workspace:${scope.workspaceId}`, workspaceId: scope.workspaceId });
    return { color: d.effective.color ?? null, logo: d.effective.logo ?? null, logoDark: d.effective.logoDark ?? null };
  }
  const d = await brandingDto({ key: 'instance', workspaceId: null });
  return { color: d.effective.color ?? null, logo: d.effective.logo ?? null, logoDark: d.effective.logoDark ?? null };
}
