import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Item = { kind: string; id: string; title: string; projectName: string; context: string | null };

/**
 * Briefing „Arbeitsfreude“ Etappe C3: Weiterarbeiten (AF14) – nur zugängliche Inhalte, je Person, löschbar; Mein Tag
 * mit Tagesfokus (AF16) – für morgen vormerken, eigene Reihenfolge; Übersicht nennt, worauf Blockiertes wartet (AF15).
 */
dbDescribe('Weiterarbeiten, Tagesfokus, Übersicht', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const recent = async (u: User) => (await as(u).get(`/api/me/recent?workspace=${ws}`)).data.items as Item[];
  const touch = (u: User, kind: string, id: string, context?: string) => as(u).post('/api/me/recent', { opId: op(), kind, id, ...(context ? { context } : {}) });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
  });

  it('Weiterarbeiten: zuletzt geöffnet zuerst, mit Bereich; nur für mich; Gelöschtes und Unerlaubtes fällt heraus', async () => {
    const a = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Stand planen' })).data;
    const b = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Flyer drucken' })).data;
    const page = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Briefing' })).data;
    expect((await touch(ana, 'task', a.id)).status).toBe(200);
    await touch(ana, 'page', page.id);
    await touch(ben, 'task', b.id, 'kommentare');
    expect((await recent(ana)).map((x) => x.title)).toEqual(['Briefing', 'Stand planen']);
    expect(await recent(ben)).toMatchObject([{ kind: 'task', title: 'Flyer drucken', context: 'kommentare', projectName: 'Messe' }]);
    // erneut geöffnet: nach vorn, nicht doppelt
    await touch(ana, 'task', a.id);
    expect((await recent(ana)).map((x) => x.title)).toEqual(['Stand planen', 'Briefing']);
    // gelöscht → fällt heraus
    await as(ana).del(`/api/tasks/${a.id}`, { opId: op() });
    expect((await recent(ana)).map((x) => x.title)).toEqual(['Briefing']);
    // Zugang verloren → fällt heraus; fremde Inhalte lassen sich gar nicht erst merken
    await as(ana).del(`/api/projects/${pid}/members/${ben.id}`, { opId: op() });
    expect(await recent(ben)).toEqual([]);
    expect((await touch(ben, 'task', b.id)).status).toBe(404);
    expect((await as(ben).post('/api/me/recent', { opId: op(), kind: 'task', id: b.id, context: 'Text mit Leerzeichen' })).status).toBe(400);
    // auf Wunsch löschen
    await as(ana).del('/api/me/recent', { opId: op() });
    expect(await recent(ana)).toEqual([]);
  });

  it('Tagesfokus: für morgen vormerken, eigene Reihenfolge', async () => {
    const mk = async (title: string) => (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title })).data;
    const [x, y, z] = [await mk('Eins'), await mk('Zwei'), await mk('Drei')];
    for (const t of [x, y]) await as(ana).put(`/api/tasks/${t.id}/my-day`, { opId: op(), on: true });
    await as(ana).put(`/api/tasks/${z.id}/my-day`, { opId: op(), on: true, forDay: '2026-11-03' });
    await as(ana).put('/api/me/day/order', { opId: op(), taskIds: [y.id, x.id] });
    const items = (await as(ana).get('/api/me/day?tz=Europe/Berlin')).data.items as { id: string; pinned: boolean; pinnedFor: string | null; pinRank: number | null }[];
    const by = new Map(items.map((i) => [i.id, i]));
    expect(by.get(z.id)).toMatchObject({ pinned: true, pinnedFor: '2026-11-03' });
    expect(by.get(y.id)!.pinRank).toBe(0);
    expect(by.get(x.id)!.pinRank).toBe(1);
    // wieder für heute: Tag fällt weg
    await as(ana).put(`/api/tasks/${z.id}/my-day`, { opId: op(), on: true });
    expect(((await as(ana).get('/api/me/day?tz=Europe/Berlin')).data.items as { id: string; pinnedFor: string | null }[]).find((i) => i.id === z.id)!.pinnedFor).toBeNull();
  });

  it('Übersicht: Blockiertes nennt den offenen Vorgänger', async () => {
    const pre = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Genehmigung' })).data;
    const blocked = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Aufbau' })).data;
    await as(ana).patch(`/api/tasks/${blocked.id}/dependencies`, { opId: op(), add: [pre.id], remove: [] });
    const o = (await as(ana).get(`/api/projects/${pid}/overview?today=2026-10-28`)).data;
    expect(o.attention.waitingOn).toEqual([{ taskId: blocked.id, id: pre.id, title: 'Genehmigung' }]);
  });
});
