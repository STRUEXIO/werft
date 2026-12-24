import { eq } from 'drizzle-orm';
import { randomUUID } from 'node:crypto';
import { schema } from '../../platform/db/index.js';
import { seesStructure } from '../access/service.js';
import type { CopyRun } from '../templates/types.js';

const { area, areaMember } = schema;

/** Bereiche (sichtbare, samt Baum und Sichtbarkeit); Teams nur mit Personen, die mitkommen */
export async function copyAreas(run: CopyRun) {
  if (!run.include.areas) return;
  const rows = (await run.tx.select().from(area).where(eq(area.projectId, run.from))).filter((r) => seesStructure(run.access, r.id));
  for (const r of rows) run.maps.area.set(r.id, randomUUID());
  // Eltern vor Kindern einfügen
  const done = new Set<string>();
  while (done.size < rows.length) {
    const next = rows.filter((r) => !done.has(r.id) && (!r.parentId || done.has(r.parentId) || !run.maps.area.has(r.parentId)));
    if (!next.length) break;
    await run.tx.insert(area).values(
      next.map((r) => ({
        id: run.maps.area.get(r.id)!,
        workspaceId: run.workspaceId,
        projectId: run.to,
        parentId: r.parentId ? (run.maps.area.get(r.parentId) ?? null) : null,
        name: r.name,
        color: r.color, icon: r.icon,
        position: r.position,
        visibility: r.visibility,
        // ADR 0210: sichtbar ist ein privater Bereich nur der kopierenden Person – er gehört ihr auch in der Kopie
        ownerId: r.visibility === 'private' ? run.actorId : null,
        createdBy: run.actorId,
      })),
    );
    next.forEach((r) => done.add(r.id));
  }
  if (!run.maps.area.size) return;
  const team = (await run.tx.select().from(areaMember).where(eq(areaMember.projectId, run.from))).filter((m) => run.maps.area.has(m.areaId) && run.members.has(m.userId));
  // Wer kopiert, leitet die Bereiche der obersten Ebene, damit nichts verwaist (private haben kein Team)
  const lead = rows.filter((r) => !r.parentId && r.visibility !== 'private').map((r) => ({ areaId: run.maps.area.get(r.id)!, projectId: run.to, userId: run.actorId, role: 'lead' as const }));
  const values = [...team.map((m) => ({ areaId: run.maps.area.get(m.areaId)!, projectId: run.to, userId: m.userId, role: m.role })), ...lead];
  const unique = new Map(values.map((v) => [`${v.areaId}/${v.userId}`, v]));
  if (unique.size) await run.tx.insert(areaMember).values([...unique.values()]);
}

/** Neuer Bereich für einen Inhalt (null = Allgemein, auch wenn Bereiche nicht mitkommen) */
export const mapArea = (run: CopyRun, areaId: string | null) => (areaId ? (run.maps.area.get(areaId) ?? null) : null);
