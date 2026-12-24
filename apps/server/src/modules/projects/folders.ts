import { and, asc, eq, inArray } from 'drizzle-orm';
import { LOBBY_FOLDER_DEPTH, type LobbyFolderDto } from '@werft/contracts';
import { keyBetween } from '@werft/domain';
import type { SessionUser } from '../../app/context.js';
import { notFound, unprocessable } from '../../app/errors.js';
import { db, schema, type Tx } from '../../platform/db/index.js';
import { runOperation } from '../../platform/ops.js';

/**
 * ADR 0124: persönliche Lobby-Ordner. Sie gehören einer Person in einer Arbeitsgruppe, ordnen nur ihre eigene Lobby
 * und geben keine Rechte. Auflösen statt löschen – Unterordner und Projekte rücken eine Ebene nach oben.
 */
const { lobbyFolder, projectPlace } = schema;
type Q = Tx | typeof db;

const dto = (f: typeof lobbyFolder.$inferSelect): LobbyFolderDto => ({ id: f.id, parentId: f.parentId, name: f.name, position: f.position });

async function own(q: Q, workspaceId: string, userId: string) {
  return q.select().from(lobbyFolder).where(and(eq(lobbyFolder.workspaceId, workspaceId), eq(lobbyFolder.userId, userId))).orderBy(asc(lobbyFolder.position), asc(lobbyFolder.id));
}

export async function listFolders(workspaceId: string, userId: string) {
  return (await own(db, workspaceId, userId)).map(dto);
}

/** Tiefe eines Ordners (oberste Ebene = 1) und Höhe seines Teilbaums (nur er selbst = 1) */
function depthOf(all: { id: string; parentId: string | null }[], id: string | null): number {
  let d = 0;
  for (let cur = id; cur; cur = all.find((f) => f.id === cur)?.parentId ?? null) d++;
  return d;
}
function heightOf(all: { id: string; parentId: string | null }[], id: string): number {
  const kids = all.filter((f) => f.parentId === id);
  return 1 + (kids.length ? Math.max(...kids.map((k) => heightOf(all, k.id))) : 0);
}

const lastPosition = (all: { parentId: string | null; position: string }[], parentId: string | null) => keyBetween(all.filter((f) => f.parentId === parentId).at(-1)?.position ?? null, null);

export async function createFolder(actor: SessionUser, workspaceId: string, input: { opId: string; id: string; name: string; parentId: string | null }) {
  return runOperation<LobbyFolderDto>({ scope: workspaceId, actorId: actor.id, opId: input.opId, kind: 'lobby.folder.create', request: input }, 201, async (tx) => {
    const all = await own(tx, workspaceId, actor.id);
    if (input.parentId && !all.some((f) => f.id === input.parentId)) throw notFound();
    if (depthOf(all, input.parentId) + 1 > LOBBY_FOLDER_DEPTH) throw unprocessable(`Ordner lassen sich höchstens ${LOBBY_FOLDER_DEPTH} Ebenen tief schachteln.`);
    const [row] = await tx.insert(lobbyFolder).values({ id: input.id, workspaceId, userId: actor.id, parentId: input.parentId, name: input.name, position: lastPosition(all, input.parentId) }).returning();
    return dto(row!);
  });
}

export async function updateFolder(actor: SessionUser, workspaceId: string, id: string, input: { opId: string; name?: string; parentId?: string | null }) {
  return runOperation<LobbyFolderDto>({ scope: workspaceId, actorId: actor.id, opId: input.opId, kind: 'lobby.folder.update', request: { id, ...input } }, 200, async (tx) => {
    const all = await own(tx, workspaceId, actor.id);
    const me = all.find((f) => f.id === id);
    if (!me) throw notFound();
    const patch: Partial<typeof lobbyFolder.$inferInsert> = {};
    if (input.name !== undefined) patch.name = input.name;
    if (input.parentId !== undefined && input.parentId !== me.parentId) {
      if (input.parentId && !all.some((f) => f.id === input.parentId)) throw notFound();
      // kein Ordner in sich selbst oder einen eigenen Unterordner
      for (let cur = input.parentId; cur; cur = all.find((f) => f.id === cur)?.parentId ?? null) if (cur === id) throw unprocessable('Ein Ordner kann nicht in sich selbst liegen.');
      if (depthOf(all, input.parentId) + heightOf(all, id) > LOBBY_FOLDER_DEPTH) throw unprocessable(`Ordner lassen sich höchstens ${LOBBY_FOLDER_DEPTH} Ebenen tief schachteln.`);
      patch.parentId = input.parentId;
      patch.position = lastPosition(all.filter((f) => f.id !== id), input.parentId);
    }
    const [row] = Object.keys(patch).length ? await tx.update(lobbyFolder).set(patch).where(eq(lobbyFolder.id, id)).returning() : [me];
    return dto(row!);
  });
}

/** Auflösen: Unterordner und Projekte rücken in den übergeordneten Ordner (bzw. auf die oberste Ebene) */
export async function dissolveFolder(actor: SessionUser, workspaceId: string, id: string, opId: string) {
  return runOperation<{ dissolved: true; projects: number; folders: number }>({ scope: workspaceId, actorId: actor.id, opId, kind: 'lobby.folder.dissolve', request: { id } }, 200, async (tx) => {
    const all = await own(tx, workspaceId, actor.id);
    const me = all.find((f) => f.id === id);
    if (!me) throw notFound();
    const kids = all.filter((f) => f.parentId === id);
    let position = all.filter((f) => f.parentId === me.parentId).at(-1)?.position ?? null;
    for (const k of kids) {
      position = keyBetween(position, null);
      await tx.update(lobbyFolder).set({ parentId: me.parentId, position }).where(eq(lobbyFolder.id, k.id));
    }
    const moved = me.parentId
      ? await tx.update(projectPlace).set({ folderId: me.parentId }).where(eq(projectPlace.folderId, id)).returning({ id: projectPlace.projectId })
      : await tx.delete(projectPlace).where(eq(projectPlace.folderId, id)).returning({ id: projectPlace.projectId });
    await tx.delete(lobbyFolder).where(eq(lobbyFolder.id, id));
    return { dissolved: true as const, projects: moved.length, folders: kids.length };
  });
}

/** Projekt in einen eigenen Ordner legen (null = oberste Ebene). Wer das Projekt sieht, darf es in seiner Lobby ordnen. */
export async function placeProject(actor: SessionUser, workspaceId: string, projectId: string, input: { opId: string; folderId: string | null }) {
  return runOperation<{ folderId: string | null }>({ scope: workspaceId, actorId: actor.id, opId: input.opId, kind: 'lobby.place', request: { projectId, ...input } }, 200, async (tx) => {
    if (input.folderId) {
      const [f] = await tx.select({ id: lobbyFolder.id }).from(lobbyFolder).where(and(eq(lobbyFolder.id, input.folderId), eq(lobbyFolder.workspaceId, workspaceId), eq(lobbyFolder.userId, actor.id)));
      if (!f) throw notFound();
      await tx.insert(projectPlace).values({ userId: actor.id, projectId, folderId: input.folderId }).onConflictDoUpdate({ target: [projectPlace.userId, projectPlace.projectId], set: { folderId: input.folderId } });
    } else await tx.delete(projectPlace).where(and(eq(projectPlace.userId, actor.id), eq(projectPlace.projectId, projectId)));
    return { folderId: input.folderId };
  });
}

/** Für die Projektkarten: Ordner je Projekt (nur eigene Plätze) */
export async function placesOf(q: Q, userId: string, projectIds: string[]) {
  if (!projectIds.length) return new Map<string, string>();
  const rows = await q.select({ projectId: projectPlace.projectId, folderId: projectPlace.folderId }).from(projectPlace).where(and(eq(projectPlace.userId, userId), inArray(projectPlace.projectId, projectIds)));
  return new Map(rows.map((r) => [r.projectId, r.folderId]));
}
