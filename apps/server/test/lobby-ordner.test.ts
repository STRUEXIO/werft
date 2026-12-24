import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0124 (Nachprüfung 0.111 U03 Stufe 2): Lobby-Ordner sind persönlich – sie ordnen nur die eigene Lobby, geben
 * keine Rechte, lassen sich schachteln (höchstens drei Ebenen) und werden aufgelöst statt gelöscht.
 */
dbDescribe('Persönliche Lobby-Ordner', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let p1: string;
  let p2: string;
  const as = (u: User) => client(app, u.cookie);
  const cards = async (u: User) => (await as(u).get(`/api/workspaces/${ws}/projects`)).data.items as { id: string; folderId: string | null }[];
  const folders = async (u: User) => (await as(u).get(`/api/workspaces/${ws}/lobby-folders`)).data.items as { id: string; parentId: string | null; name: string }[];
  const mk = async (u: User, name: string, parentId: string | null = null) => as(u).post(`/api/workspaces/${ws}/lobby-folders`, { opId: op(), id: randomUUID(), name, parentId });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    p1 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest' })).data.id;
    p2 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Herbstmarkt' })).data.id;
    await as(ana).post(`/api/projects/${p1}/members`, { opId: op(), userId: ben.id });
  });

  it('Ordner anlegen, Projekt hineinlegen – nur in der eigenen Lobby', async () => {
    const f = (await mk(ana, 'Feste 2026')).data;
    expect(f).toMatchObject({ name: 'Feste 2026', parentId: null });
    expect((await as(ana).put(`/api/projects/${p1}/place`, { opId: op(), folderId: f.id })).data).toEqual({ folderId: f.id });
    expect((await cards(ana)).find((c) => c.id === p1)!.folderId).toBe(f.id);
    // Ben sieht weder Ana's Ordner noch eine Änderung seiner Lobby
    expect(await folders(ben)).toEqual([]);
    expect((await cards(ben)).find((c) => c.id === p1)!.folderId).toBeNull();
    // fremde Ordner sind nicht nutzbar
    expect((await as(ben).put(`/api/projects/${p1}/place`, { opId: op(), folderId: f.id })).status).toBe(404);
    expect((await as(ben).patch(`/api/workspaces/${ws}/lobby-folders/${f.id}`, { opId: op(), name: 'meins' })).status).toBe(404);
    // Ordner geben keine Rechte: Ben kann ein Projekt, das er nicht sieht, nicht ablegen
    const own = (await mk(ben, 'Ben')).data;
    expect((await as(ben).put(`/api/projects/${p2}/place`, { opId: op(), folderId: own.id })).status).toBe(404);
  });

  it('Schachteln höchstens drei Ebenen, kein Ordner in sich selbst', async () => {
    const a = (await mk(ana, 'A')).data;
    const b = (await mk(ana, 'B', a.id)).data;
    const c = (await mk(ana, 'C', b.id)).data;
    expect((await mk(ana, 'D', c.id)).status).toBe(422);
    expect((await as(ana).patch(`/api/workspaces/${ws}/lobby-folders/${a.id}`, { opId: op(), parentId: c.id })).status).toBe(422);
    const x = (await mk(ana, 'X')).data;
    // A (Höhe 3) unter X ergäbe vier Ebenen
    expect((await as(ana).patch(`/api/workspaces/${ws}/lobby-folders/${a.id}`, { opId: op(), parentId: x.id })).status).toBe(422);
    // C unter X ist erlaubt, Umbenennen auch
    expect((await as(ana).patch(`/api/workspaces/${ws}/lobby-folders/${c.id}`, { opId: op(), parentId: x.id, name: 'C neu' })).data).toMatchObject({ parentId: x.id, name: 'C neu' });
  });

  it('Auflösen: Unterordner und Projekte rücken eine Ebene nach oben', async () => {
    const top = (await mk(ana, 'Oben')).data;
    const mid = (await mk(ana, 'Mitte', top.id)).data;
    const low = (await mk(ana, 'Unten', mid.id)).data;
    await as(ana).put(`/api/projects/${p2}/place`, { opId: op(), folderId: mid.id });
    const r = await as(ana).post(`/api/workspaces/${ws}/lobby-folders/${mid.id}/dissolve`, { opId: op() });
    expect(r.data).toEqual({ dissolved: true, projects: 1, folders: 1 });
    expect((await cards(ana)).find((c) => c.id === p2)!.folderId).toBe(top.id);
    expect((await folders(ana)).find((f) => f.id === low.id)!.parentId).toBe(top.id);
    // oberste Ebene auflösen: Projekt ohne Ordner
    await as(ana).post(`/api/workspaces/${ws}/lobby-folders/${top.id}/dissolve`, { opId: op() });
    expect((await cards(ana)).find((c) => c.id === p2)!.folderId).toBeNull();
    expect((await folders(ana)).find((f) => f.id === low.id)!.parentId).toBeNull();
    // zurück auf oberste Ebene per Menü
    await as(ana).put(`/api/projects/${p2}/place`, { opId: op(), folderId: low.id });
    await as(ana).put(`/api/projects/${p2}/place`, { opId: op(), folderId: null });
    expect((await cards(ana)).find((c) => c.id === p2)!.folderId).toBeNull();
  });
});
