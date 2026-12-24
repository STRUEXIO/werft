import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0122 (Nachprüfung 0.111 U03, Paket D): Archiv ist eindeutig – nur lesen für alle, laufende Timer enden (Zeit
 * bleibt als Entwurf), Regeln/Formulare ruhen; Wiederherstellen durch die Leitung. Favoriten sind persönlich.
 */
dbDescribe('Projekt archivieren und wiederherstellen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  let version: number;
  const as = (u: User) => client(app, u.cookie);
  const cards = async (u: User, archived = false) => (await as(u).get(`/api/workspaces/${ws}/projects${archived ? '?archived=1' : ''}`)).data.items as { id: string; favorite: boolean; teams: unknown[]; archived: boolean }[];

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest 2026' })).data;
    pid = p.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const cur = (await as(ana).get(`/api/projects/${pid}`)).data;
    version = (await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: cur.version, patch: { tools: ['time'] } })).data.version;
  });

  it('Archivieren: Timer endet mit Entwurf, danach nur lesen – auch für die Leitung', async () => {
    const taskId = (await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Zelt abbauen' })).data.id;
    expect((await as(ben).post(`/api/projects/${pid}/timer/start`, { opId: op(), taskId })).status).toBeLessThan(300);
    const cur = (await as(ana).get(`/api/projects/${pid}`)).data;
    const r = await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: cur.version, patch: { archived: true } });
    expect(r.data.archived).toBe(true);
    version = r.data.version;
    const time = (await as(ben).get(`/api/projects/${pid}/time?from=2000-01-01&to=2100-01-01`)).data;
    expect(time.timer ?? null).toBeNull();
    expect(time.entries).toEqual([expect.objectContaining({ taskId, state: 'draft', note: 'Beim Archivieren des Projekts beendet' })]);
    // nur lesen
    expect((await as(ben).get(`/api/projects/${pid}/tasks`)).status).toBe(200);
    const w = await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'noch was' });
    expect(w).toMatchObject({ status: 409, data: { code: 'project_archived' } });
    expect((await as(ben).patch(`/api/tasks/${taskId}`, { opId: op(), expectedVersion: 1, patch: { title: 'x' } })).data.code).toBe('project_archived');
    expect((await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: version, patch: { name: 'Umbenannt' } })).data.code).toBe('project_archived');
  });

  it('Favorit bleibt persönlich, auch im Archiv; Lobby trennt Archiv', async () => {
    expect((await as(ben).put(`/api/projects/${pid}/favorite`, { opId: op(), on: true })).status).toBe(200);
    expect((await cards(ben, true)).find((c) => c.id === pid)).toMatchObject({ favorite: true, archived: true, teams: [] });
    expect((await cards(ana, true)).find((c) => c.id === pid)!.favorite).toBe(false);
    expect((await cards(ben)).some((c) => c.id === pid)).toBe(false);
  });

  it('Wiederherstellen nur durch die Leitung; danach wieder schreibbar', async () => {
    expect((await as(ben).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: version, patch: { archived: false } })).status).toBe(403);
    const r = await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: version, patch: { archived: false } });
    expect(r.data.archived).toBe(false);
    expect((await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Nachbereitung' })).status).toBe(201);
    expect((await cards(ben)).find((c) => c.id === pid)!.favorite).toBe(true);
    // Verlauf nennt Archivieren und Wiederherstellen
    const acts = JSON.stringify((await as(ana).get(`/api/projects/${pid}/activity`)).data);
    expect(acts).toContain('project-archived');
    expect(acts).toContain('project-restored');
  });
});
