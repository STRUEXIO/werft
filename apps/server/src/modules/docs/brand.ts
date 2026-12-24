import { eq } from 'drizzle-orm';
import { todayIn } from '@werft/domain';
import { config } from '../../app/config.js';
import { db, schema } from '../../platform/db/index.js';
import { publicBrand } from '../administration/publicBrand.js';
import { brandLogo, type DocBrand } from './richtext.js';

/**
 * 0.309: notes in the corporate design – the project's effective colour and logo (same inheritance as the app:
 * project → team → workspace → instance), and a footer with project name and date.
 */
export async function docBrand(projectId: string): Promise<DocBrand & { logoUri: string | null; project: string; day: string }> {
  const b = await publicBrand(projectId);
  const [p] = await db.select({ name: schema.project.name }).from(schema.project).where(eq(schema.project.id, projectId));
  const day = todayIn(config.timeZone).split('-').reverse().join('.');
  const project = p?.name ?? '';
  return { color: b.color ?? '#c2410c', logo: brandLogo(b.logo), logoUri: b.logo ?? null, project, day, footer: [project, `Stand ${day}`].filter(Boolean).join(' · ') };
}
