import { and, eq } from 'drizzle-orm';
import type { ToolAudienceDto } from '@werft/contracts';
import { isLinkGuestEmail, TOOL_REGISTRY, toolVisible, type GuestAccess, type ProjectTool } from '@werft/domain';
import { db, schema } from '../../platform/db/index.js';

/**
 * W1 (ADR 0070): Vorschau beim Zuschalten eines Werkzeugs – wer es sieht und wer nicht, nach derselben Regel wie der
 * Snapshot (`toolVisible`). Rein lesend, nur für die Projektleitung. Gäste mit Teilfreigabe sehen im Werkzeug nur
 * Inhalte ihrer Bereiche/Aufgaben (`scoped`).
 */
export async function toolAudience(projectId: string, tool: ProjectTool): Promise<ToolAudienceDto> {
  const rows = await db
    .select({ m: schema.projectMember, name: schema.user.name, email: schema.user.email })
    .from(schema.projectMember)
    .innerJoin(schema.user, eq(schema.user.id, schema.projectMember.userId))
    .where(and(eq(schema.projectMember.projectId, projectId)));
  const sees = { leads: 0, members: 0, guests: 0, linkGuests: 0 };
  const hidden = { members: 0, guests: 0, linkGuests: 0 };
  const hiddenNames: string[] = [];
  let scoped = 0;
  for (const { m, name, email } of rows) {
    const guest = m.role === 'guest';
    const link = guest && isLinkGuestEmail(email);
    const v = { lead: m.role === 'lead', guest, stage: (m.guestAccess ?? 'edit') as GuestAccess, material: m.scopeMaterial, tools: m.role === 'lead' ? null : m.guestTools };
    const bucket = v.lead ? 'leads' : link ? 'linkGuests' : guest ? 'guests' : 'members';
    if (toolVisible(tool, v)) {
      sees[bucket]++;
      if (guest && (!m.guestWhole || m.guestOnlyAssigned)) scoped++;
    } else {
      hidden[bucket as keyof typeof hidden]++;
      if (!link) hiddenNames.push(name);
    }
  }
  return { tool, audience: TOOL_REGISTRY[tool].audience, sensitive: TOOL_REGISTRY[tool].sensitive, sees, hidden, scoped, hiddenNames: hiddenNames.sort((a, b) => a.localeCompare(b, 'de')).slice(0, 20) };
}
