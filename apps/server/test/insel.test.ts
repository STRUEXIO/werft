import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * Paket P9 „Projekt-Insel“: Werkzeuge zuschalten und ausblenden, Startseite, Projektstatus, Übersicht (nächste
 * Termine, Angeheftetes, Fortschritt), Board-Spalten sortieren und WIP-Limit.
 */
dbDescribe('Projekt-Insel', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: { cookie: string; id: string };
  let ben: { cookie: string; id: string };
  let pid: string;
  const c = () => client(app, ana.cookie);
  const b = () => client(app, ben.cookie);
  const project = async () => (await c().get(`/api/projects/${pid}`)).data;
  const patch = async (p: Record<string, unknown>, who = c) => who().patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: (await project()).version, patch: p });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await c().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    await c().post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
  });

  it('schlichter Start: keine Werkzeuge, Startseite Aufgaben, kein Status', async () => {
    const p = await project();
    expect([p.tools, p.home, p.health]).toEqual([[], 'tasks', null]);
  });

  it('Übersicht zuschalten, als Startseite wählen, ausblenden ohne Datenverlust', async () => {
    expect((await patch({ home: 'overview' })).status).toBe(422); // erst zuschalten
    expect((await patch({ tools: ['overview'] })).data.tools).toEqual(['overview']);
    expect((await patch({ home: 'overview' })).data.home).toBe('overview');
    // Nur die Projektleitung schaltet zu
    expect((await patch({ tools: [] }, b)).status).toBe(403);
    // W07: die Startseite nicht still ausblenden – erst andere Startseite wählen (gleichzeitig zulässig)
    expect((await patch({ tools: [] })).status).toBe(422);
    const off = await patch({ tools: [], home: 'tasks' });
    expect([off.data.tools, off.data.home]).toEqual([[], 'tasks']);
    await patch({ tools: ['overview'] });
  });

  it('Projektstatus mit Notiz: wer und wann, im Verlauf', async () => {
    const r = await patch({ health: { kind: 'at_risk', note: 'Busse noch offen' } });
    expect(r.data.health).toMatchObject({ kind: 'at_risk', note: 'Busse noch offen', by: ana.id });
    expect(typeof r.data.health.at).toBe('string');
    const act = (await c().get(`/api/projects/${pid}/activity`)).data.items;
    expect(act[0].meta).toMatchObject({ action: 'health', name: 'at_risk', excerpt: 'Busse noch offen' });
    expect((await patch({ health: null })).data.health).toBeNull();
  });

  it('Übersicht: nächste Termine, Überfälliges, Angeheftetes, Fortschritt', async () => {
    const mk = async (title: string, dueDate?: string) => (await c().post(`/api/projects/${pid}/tasks`, { opId: op(), title, ...(dueDate ? { dueDate } : {}) })).data;
    const alt = await mk('Versicherung', '2026-10-20');
    await mk('Busse', '2026-10-28');
    await mk('Plakate', '2026-12-01'); // zu weit weg
    const erledigt = await mk('Erledigt', '2026-10-27');
    await c().patch(`/api/tasks/${erledigt.id}`, { opId: op(), expectedVersion: erledigt.version, patch: { completed: true } });
    const pin = await c().put(`/api/tasks/${alt.id}/pin`, { opId: op(), on: true });
    expect([pin.data.onOverview, pin.data.version]).toEqual([true, alt.version]); // keine neue Version
    const o = (await b().get(`/api/projects/${pid}/overview?today=2026-10-26`)).data;
    expect(o.upcoming.map((t: { title: string }) => t.title)).toEqual(['Busse']);
    expect(o.overdueTasks.map((t: { title: string }) => t.title)).toEqual(['Versicherung']);
    expect([o.overdue, o.open, o.done]).toEqual([1, 3, 1]);
    expect(o.pinned.map((t: { title: string }) => t.title)).toEqual(['Versicherung']);
    await c().put(`/api/tasks/${alt.id}/pin`, { opId: op(), on: false });
    expect((await c().get(`/api/projects/${pid}/overview?today=2026-10-26`)).data.pinned).toEqual([]);
    expect((await c().get(`/api/projects/${pid}/overview`)).status).toBe(400);
  });

  it('Board: Spalten sortieren und WIP-Limit (Hinweis)', async () => {
    const statuses = (await c().get(`/api/projects/${pid}/snapshot`)).data.statuses as { id: string; name: string; version: number }[];
    const [offen, , erledigt] = statuses;
    const moved = await c().post(`/api/statuses/${erledigt!.id}/move`, { opId: op(), expectedVersion: erledigt!.version, beforeId: offen!.id });
    expect(moved.status).toBe(200);
    let names = (await c().get(`/api/projects/${pid}/snapshot`)).data.statuses.map((s: { name: string }) => s.name);
    expect(names[0]).toBe(erledigt!.name);
    await c().post(`/api/statuses/${erledigt!.id}/move`, { opId: op(), expectedVersion: moved.data.version, afterId: statuses[1]!.id });
    names = (await c().get(`/api/projects/${pid}/snapshot`)).data.statuses.map((s: { name: string }) => s.name);
    expect(names).toEqual(statuses.map((s) => s.name));
    const w = await c().patch(`/api/statuses/${offen!.id}`, { opId: op(), expectedVersion: offen!.version, patch: { wipLimit: 3 } });
    expect(w.data.wipLimit).toBe(3);
    expect((await c().patch(`/api/statuses/${offen!.id}`, { opId: op(), expectedVersion: w.data.version, patch: { wipLimit: 0 } })).status).toBe(400);
  });
});
