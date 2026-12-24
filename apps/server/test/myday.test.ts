import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Paket P7: Mein Tag (projektübergreifend, nur Sichtbares, persönliches Vormerken) und Suche der Befehlspalette.
 */
dbDescribe('Mein Tag und Suche', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pA: string;
  let pB: string;
  let pBen: string;
  const as = (u: User) => client(app, u.cookie);
  const task = async (u: User, pid: string, title: string, extra: Record<string, unknown> = {}) =>
    (await as(u).post(`/api/projects/${pid}/tasks`, { opId: op(), title, ...extra })).data;
  const day = async (u: User) => (await as(u).get('/api/me/day?tz=Europe/Berlin')).data;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pA = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    pB = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Förderantrag 100%' })).data.id;
    pBen = (await as(ben).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Bens Geheimprojekt' })).data.id;
    await as(ana).post(`/api/projects/${pA}/members`, { opId: op(), userId: ben.id });
  });

  it('zeigt mir Zugewiesenes und Vorgemerktes aus allen Projekten – nichts von anderen', async () => {
    const busse = await task(ana, pA, 'Busse buchen', { assigneeIds: [ana.id], dueDate: '2026-10-26' });
    await task(ana, pA, 'Zelte prüfen', { assigneeIds: [ben.id] });
    const skizze = await task(ana, pB, 'Skizze schreiben');
    await task(ben, pBen, 'Geheim', { assigneeIds: [ben.id] });
    const r = await as(ana).put(`/api/tasks/${skizze.id}/my-day`, { opId: op(), on: true });
    expect(r.data).toEqual({ pinned: true });
    const d = await day(ana);
    expect(d.items.map((t: { title: string; pinned: boolean }) => `${t.title}:${t.pinned}`).sort()).toEqual(['Busse buchen:false', 'Skizze schreiben:true']);
    expect(d.projects.map((p: { name: string }) => p.name).sort()).toEqual(['Förderantrag 100%', 'Sommercamp']);
    expect(d.projects.every((p: { cursor: number }) => p.cursor > 0)).toBe(true);
    expect((await day(ben)).items.map((t: { title: string }) => t.title).sort()).toEqual(['Geheim', 'Zelte prüfen']);
    expect((await as(ben).put(`/api/tasks/${skizze.id}/my-day`, { opId: op(), on: true })).status).toBe(404); // fremdes Projekt
    void busse;
  });

  it('aus Mein Tag angelegt = vorgemerkt; heute Erledigtes; Entfernen; archivierte Projekte bleiben draußen', async () => {
    const neu = await task(ana, pA, 'Elternbrief', { assigneeIds: [ana.id], myDay: true });
    let d = await day(ana);
    expect(d.items.find((t: { id: string }) => t.id === neu.id)?.pinned).toBe(true);
    await as(ana).patch(`/api/tasks/${neu.id}`, { opId: op(), expectedVersion: neu.version, patch: { completed: true } });
    d = await day(ana);
    expect(d.items.some((t: { id: string }) => t.id === neu.id)).toBe(false);
    expect(d.doneToday.map((t: { title: string }) => t.title)).toEqual(['Elternbrief']);
    const skizze = d.items.find((t: { title: string }) => t.title === 'Skizze schreiben');
    await as(ana).put(`/api/tasks/${skizze.id}/my-day`, { opId: op(), on: false });
    expect((await day(ana)).items.some((t: { title: string }) => t.title === 'Skizze schreiben')).toBe(false);
    const proj = (await as(ana).get(`/api/projects/${pA}`)).data;
    await as(ana).patch(`/api/projects/${pA}`, { opId: op(), expectedVersion: proj.version, patch: { archived: true } });
    expect((await day(ana)).items).toHaveLength(0);
    await as(ana).patch(`/api/projects/${pA}`, { opId: op(), expectedVersion: proj.version + 1, patch: { archived: false } });
  });

  it('ungelesene Erwähnungen stehen mit in Mein Tag', async () => {
    const t = await task(ben, pA, 'Material');
    await as(ben).post(`/api/tasks/${t.id}/comments`, { opId: op(), body: `<@${ana.id}> schaust du drüber?` });
    const d = await day(ana);
    expect(d.mentions).toHaveLength(1);
    expect(d.mentions[0]).toMatchObject({ kind: 'mention', title: 'Material' });
  });

  it('Suche: nur sichtbare Projekte und Aufgaben, Sonderzeichen sind kein Platzhalter', async () => {
    const r = (await as(ana).get('/api/search?q=bu')).data;
    expect(r.tasks.map((t: { title: string }) => t.title)).toEqual(['Busse buchen']);
    expect((await as(ana).get('/api/search?q=geheim')).data).toEqual({ projects: [], tasks: [], files: [], pages: [], topics: [], journal: [], events: [], contacts: [] });
    expect((await as(ben).get('/api/search?q=geheim')).data.projects.map((p: { name: string }) => p.name)).toEqual(['Bens Geheimprojekt']);
    expect((await as(ana).get(`/api/search?q=${encodeURIComponent('100%')}`)).data.projects.map((p: { name: string }) => p.name)).toEqual(['Förderantrag 100%']);
    expect((await as(ana).get(`/api/search?q=${encodeURIComponent('%')}`)).data).toEqual({ projects: [], tasks: [], files: [], pages: [], topics: [], journal: [], events: [], contacts: [] });
    expect((await as(ana).get(`/api/search?q=${encodeURIComponent('_%')}`)).data.tasks).toEqual([]);
    // Audit F16: „In diesem Projekt“
    expect((await as(ana).get(`/api/search?q=bu&project=${pA}`)).data.tasks.map((t: { title: string }) => t.title)).toEqual(['Busse buchen']);
    expect((await as(ana).get(`/api/search?q=bu&project=${pB}`)).data.tasks).toEqual([]);
    expect((await as(ana).get(`/api/search?q=f%C3%B6rder&project=${pA}`)).data.projects).toEqual([]);
    expect((await as(ana).get(`/api/search?q=geheim&project=${pBen}`)).data).toEqual({ projects: [], tasks: [], files: [], pages: [], topics: [], journal: [], events: [], contacts: [] });
    expect((await as(ana).get('/api/search?q=bu&project=kaputt')).status).toBe(404);
  });
});
