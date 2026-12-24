import { and, eq, or, sql } from 'drizzle-orm';
import type { Branding } from '@werft/contracts';
import { db, schema, type Tx } from '../../platform/db/index.js';
export const emptyBrand: Branding = { color: null, logo: null, teamId: null };
export async function getAppearance(q: Tx | typeof db, key: string, workspaceId: string | null) {
  const [row] = await q
    .select()
    .from(schema.appearance)
    .where(workspaceId ? and(eq(schema.appearance.key, key), eq(schema.appearance.workspaceId, workspaceId)) : eq(schema.appearance.key, 'instance'));
  return row;
}
export async function getTeams(q: Tx | typeof db, workspaceId: string) {
  return q.select().from(schema.team).where(eq(schema.team.workspaceId, workspaceId)).orderBy(schema.team.name);
}
export async function getTeam(q: Tx | typeof db, workspaceId: string, id: string) {
  const [row] = await q
    .select()
    .from(schema.team)
    .where(and(eq(schema.team.workspaceId, workspaceId), eq(schema.team.id, id)));
  return row;
}
export async function getInstance(q: Tx | typeof db = db) {
  const [row] = await q.select().from(schema.instanceSettings).where(eq(schema.instanceSettings.id, 'instance'));
  return row;
}

/** Lobby: Colors collected resolve without reloading large logos for each card. */
export async function projectColors(q: Tx | typeof db, workspaceId: string, projects: { id: string; color: string | null }[]) {
  const rows = await q
    .select({
      key: schema.appearance.key,
      color: sql<string | null>`${schema.appearance.branding}->>'color'`,
      teamId: sql<string | null>`${schema.appearance.branding}->>'teamId'`,
    })
    .from(schema.appearance)
    .where(or(eq(schema.appearance.workspaceId, workspaceId), eq(schema.appearance.key, 'instance')));
  const byKey = new Map(rows.map((r) => [r.key, r])),
    teams = await getTeams(q, workspaceId);
  return new Map(
    projects.map((p) => {
      const own = byKey.get(`project:${p.id}`),
        selected = own?.teamId ? teams.find((t) => t.id === own.teamId && !t.archived && t.projectIds.includes(p.id)) : null;
      const color = own ? own.color : p.color;
      return [
        p.id,
        color ??
          (selected ? byKey.get(`team:${selected.id}`)?.color : null) ??
          byKey.get(`workspace:${workspaceId}`)?.color ??
          byKey.get('instance')?.color ??
          null,
      ];
    }),
  );
}

/** ADR 0248: Lobby – effective cover image per project as address (without loading the images themselves). */
export async function projectCovers(q: Tx | typeof db, workspaceId: string, ids: string[]) {
  const rows = await q
    .select({
      key: schema.appearance.key,
      tag: sql<string | null>`left(md5(${schema.appearance.branding}->>'cover'), 10)`,
      focus: sql<number | null>`(${schema.appearance.branding}->>'coverFocus')::int`,
      teamId: sql<string | null>`${schema.appearance.branding}->>'teamId'`,
    })
    .from(schema.appearance)
    .where(or(eq(schema.appearance.workspaceId, workspaceId), eq(schema.appearance.key, 'instance')));
  const byKey = new Map(rows.map((r) => [r.key, r])),
    teams = await getTeams(q, workspaceId);
  return new Map(
    ids.map((id) => {
      const own = byKey.get(`project:${id}`),
        selected = own?.teamId ? teams.find((t) => t.id === own.teamId && !t.archived && t.projectIds.includes(id)) : null;
      const src = [own, selected ? byKey.get(`team:${selected.id}`) : undefined, byKey.get(`workspace:${workspaceId}`), byKey.get('instance')].find((r) => r?.tag);
      return [id, src?.tag ? { url: `/api/appearance/project/${id}/cover?v=${src.tag}`, focus: src.focus ?? 50 } : null] as const;
    }),
  );
}
