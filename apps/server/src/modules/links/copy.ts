import { eq } from 'drizzle-orm';
import { schema } from '../../platform/db/index.js';
import { chunked, type CopyRun } from '../templates/types.js';

const { contentLink, linkRole } = schema;

/** Verknüpfungen kommen mit, wenn beide Enden mitkommen (Themen werden nicht kopiert) – nie ein Verweis ins Original */
export async function copyLinks(run: CopyRun) {
  const rows = await run.tx.select().from(contentLink).where(eq(contentLink.projectId, run.from));
  const map = { approval: new Map<string, string>(), comment: new Map<string, string>(), journal: new Map<string, string>(), task: run.maps.task, page: run.maps.page, file: run.maps.file, topic: new Map<string, string>(), intake: new Map<string, string>(), event: run.maps.event, decision: new Map<string, string>(), goal: run.maps.goal, risk: run.maps.risk, budget: run.maps.budget, contact: new Map<string, string>(), shift: new Map<string, string>(), folder: run.maps.folder } as const;
  const values = rows
    .filter((r) => map[r.aKind].has(r.aId) && map[r.bKind].has(r.bId))
    .map((r) => {
      const a = { kind: r.aKind, id: map[r.aKind].get(r.aId)! };
      const b = { kind: r.bKind, id: map[r.bKind].get(r.bId)! };
      const swap = !(`${a.kind}:${a.id}` < `${b.kind}:${b.id}`);
      const [x, y] = swap ? [b, a] : [a, b];
      // W11: Anlass bleibt Anlass, auch wenn die neue Reihenfolge die Enden tauscht
      const origin = r.origin ? (swap ? (r.origin === 'a' ? 'b' : 'a') : r.origin) : null;
      return { workspaceId: run.workspaceId, projectId: run.to, aKind: x.kind, aId: x.id, bKind: y.kind, bId: y.id, origin, meaning: origin ? r.meaning : null, createdBy: run.actorId };
    });
  await chunked(values, 1000, (part) => run.tx.insert(contentLink).values(part).onConflictDoNothing());
}

/**
 * ADR 0135: Rollen kommen als offene Rollen mit (Kontakte werden nie kopiert) – „liefert: Beamer“ bleibt als Platzhalter
 * am neuen Anlass, bis jemand eine Person zuordnet. Keine Einladung, kein Konto, keine Personendaten.
 */
export async function copyLinkRoles(run: CopyRun) {
  const rows = await run.tx.select().from(linkRole).where(eq(linkRole.projectId, run.from));
  const maps: Partial<Record<string, Map<string, string>>> = { task: run.maps.task, page: run.maps.page, file: run.maps.file, event: run.maps.event, goal: run.maps.goal, risk: run.maps.risk, budget: run.maps.budget, folder: run.maps.folder };
  const seen = new Set<string>();
  const values = [];
  for (const r of rows.sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime())) {
    const to = maps[r.targetKind]?.get(r.targetId);
    if (!to) continue;
    const k = `${to}|${r.role.toLowerCase()}|${r.contribution ?? ''}`;
    if (seen.has(k)) continue;
    seen.add(k);
    values.push({ id: crypto.randomUUID(), workspaceId: run.workspaceId, projectId: run.to, contactId: null, targetKind: r.targetKind, targetId: to, role: r.role, contribution: r.contribution, createdBy: run.actorId });
  }
  await chunked(values, 1000, (part) => run.tx.insert(linkRole).values(part));
}
