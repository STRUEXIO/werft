import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type Task = { id: string; title: string; listId: string; statusId: string; completedAt: string | null; version: number };
type List = { id: string; name: string | null; version: number };
type Status = { id: string; name: string; category: string; version: number };

/**
 * Paket P4 „Erster Ausbau“ (Briefing, Seite 6): weitere Listen, Board-Spalten, bestehende Aufgaben verschieben.
 * Abnahme: keine Datenkopie, Links bleiben gültig, nach Zusammenführen stimmen Anzahl, Reihenfolge und IDs.
 */
dbDescribe('Listen und Board-Spalten', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: { cookie: string; id: string };
  let ben: { cookie: string; id: string };
  let pid: string;
  let otherPid: string;
  const c = () => client(app, ana.cookie);
  const snapshot = async () => (await c().get(`/api/projects/${pid}/snapshot`)).data as { lists: List[]; statuses: Status[] };
  const tasksOf = async (state: 'open' | 'done' = 'open') => (await c().get(`/api/projects/${pid}/tasks?state=${state}`)).data.items as Task[];

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await c().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    otherPid = (await client(app, ben.cookie).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Fremd' })).data.id;
    await c().post(`/api/projects/${pid}/tasks/bulk`, { opId: op(), titles: ['Anmeldung', 'Busse', 'Material', 'Betreuer'] });
  });

  it('zweite Liste: anlegen, vorhandene Aufgaben zuordnen – IDs bleiben', async () => {
    const r = await c().post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Vor Ort' });
    expect(r.status).toBe(201);
    const before = await tasksOf();
    const busse = before.find((t) => t.title === 'Busse')!;
    const moved = await c().post(`/api/tasks/${busse.id}/move`, { opId: op(), expectedVersion: busse.version, listId: r.data.id });
    expect(moved.data).toMatchObject({ id: busse.id, listId: r.data.id });
    expect((await c().get(`/api/tasks/${busse.id}`)).data.title).toBe('Busse');
  });

  it('Listen umsortieren über Nachbarn', async () => {
    const { lists } = await snapshot();
    expect(lists.map((l) => l.name)).toEqual([null, 'Vor Ort']);
    const vorOrt = lists[1]!;
    const r = await c().post(`/api/lists/${vorOrt.id}/move`, { opId: op(), expectedVersion: vorOrt.version, beforeId: lists[0]!.id });
    expect(r.status).toBe(200);
    expect((await snapshot()).lists.map((l) => l.name)).toEqual(['Vor Ort', null]);
    const stale = await c().post(`/api/lists/${vorOrt.id}/move`, { opId: op(), expectedVersion: vorOrt.version, afterId: lists[0]!.id });
    expect(stale.status).toBe(409);
  });

  it('Zusammenführen: Anzahl, Reihenfolge und IDs stimmen; erledigte und archivierte wandern mit; Wiederholung ist sicher', async () => {
    const { lists } = await snapshot();
    const [vorOrt, first] = lists as [List, List];
    // In „Vor Ort“: Busse + zwei neue, eine davon erledigt, eine archiviert
    const a = (await c().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Zelte', listId: vorOrt.id })).data as Task;
    const b = (await c().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Grill', listId: vorOrt.id })).data as Task;
    const gone = (await c().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Weg', listId: vorOrt.id })).data as Task;
    await c().patch(`/api/tasks/${b.id}`, { opId: op(), expectedVersion: b.version, patch: { completed: true } });
    await c().del(`/api/tasks/${gone.id}`, { opId: op() });
    const firstBefore = (await tasksOf()).filter((t) => t.listId === first.id).map((t) => t.id);
    const sourceOpen = (await tasksOf()).filter((t) => t.listId === vorOrt.id).map((t) => t.id);
    expect(sourceOpen).toHaveLength(2);

    const opId = op();
    const r = await c().post(`/api/lists/${vorOrt.id}/merge`, { opId, targetListId: first.id });
    expect(r.status).toBe(200);
    expect(r.data.moved).toBe(4);
    const again = await c().post(`/api/lists/${vorOrt.id}/merge`, { opId, targetListId: first.id });
    expect(again.data).toEqual(r.data);

    const after = (await tasksOf()).filter((t) => t.listId === first.id).map((t) => t.id);
    expect(after).toEqual([...firstBefore, ...sourceOpen]); // Reihenfolge: Ziel zuerst, dann die Quelle in ihrer Ordnung
    expect((await tasksOf('done')).find((t) => t.id === b.id)?.listId).toBe(first.id);
    expect((await c().get(`/api/tasks/${a.id}`)).data.id).toBe(a.id); // Link gültig
    const restored = await c().post(`/api/tasks/${gone.id}/restore`, { opId: op() });
    expect(restored.data.listId).toBe(first.id); // auch Archiviertes kam mit
    expect((await snapshot()).lists.map((l) => l.id)).toEqual([first.id]);
    expect((await c().patch(`/api/lists/${vorOrt.id}`, { opId: op(), expectedVersion: 9, patch: { name: 'x' } })).status).toBe(404);
  });

  it('Zusammenführen ist geschützt: nicht mit sich selbst, nicht über Projektgrenzen, nicht für Fremde', async () => {
    const { lists } = await snapshot();
    const self = await c().post(`/api/lists/${lists[0]!.id}/merge`, { opId: op(), targetListId: lists[0]!.id });
    expect(self.status).toBe(422);
    const foreignList = (await client(app, ben.cookie).get(`/api/projects/${otherPid}/snapshot`)).data.lists[0].id;
    expect((await c().post(`/api/lists/${lists[0]!.id}/merge`, { opId: op(), targetListId: foreignList })).status).toBe(404);
    expect((await client(app, ben.cookie).post(`/api/lists/${lists[0]!.id}/merge`, { opId: op(), targetListId: foreignList })).status).toBe(404);
    // Unabhängig von der Sortierung der IDs (Sperr-Reihenfolge): fremdes Ziel nie als „sich selbst“ behandeln
    for (let i = 0; i < 6; i++) {
      const other = (await client(app, ben.cookie).post(`/api/projects/${otherPid}/lists`, { opId: op(), name: `Fremd ${i}` })).data.id;
      expect((await c().post(`/api/lists/${lists[0]!.id}/merge`, { opId: op(), targetListId: other })).status).toBe(404);
    }
    expect((await snapshot()).lists.map((l) => l.id)).toEqual(lists.map((l) => l.id));
  });

  it('Board-Spalten: anlegen (vor „Erledigt“), umbenennen, Aufgabe direkt in einer Spalte anlegen', async () => {
    const r = await c().post(`/api/projects/${pid}/statuses`, { opId: op(), name: 'Wartet' });
    expect(r.status).toBe(201);
    expect(r.data.category).toBe('active');
    expect((await snapshot()).statuses.map((s) => s.name)).toEqual(['Offen', 'In Arbeit', 'Wartet', 'Erledigt']);
    const ren = await c().patch(`/api/statuses/${r.data.id}`, { opId: op(), expectedVersion: r.data.version, patch: { name: 'Wartet auf Rückmeldung' } });
    expect(ren.data.name).toBe('Wartet auf Rückmeldung');
    const t = await c().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Angebot Busfirma', statusId: r.data.id });
    expect(t.data).toMatchObject({ statusId: r.data.id, completedAt: null });
    const done = (await snapshot()).statuses.find((s) => s.category === 'done')!;
    const d = await c().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Schon erledigt', statusId: done.id });
    expect(d.data.completedAt).toBeTruthy();
    const foreignStatus = (await client(app, ben.cookie).get(`/api/projects/${otherPid}/snapshot`)).data.statuses[0].id;
    expect((await c().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'x', statusId: foreignStatus })).status).toBe(422);
    expect((await client(app, ben.cookie).patch(`/api/statuses/${r.data.id}`, { opId: op(), expectedVersion: 2, patch: { name: 'x' } })).status).toBe(404);
  });

  it('Spalte entfernen: Aufgaben wechseln mit, Erledigt ist optional, Selbstzuordnung ungültig', async () => {
    const { statuses } = await snapshot();
    const wait = statuses.find((s) => s.name.startsWith('Wartet'))!;
    const done = statuses.find((s) => s.category === 'done')!;
    const open = statuses.find((s) => s.category === 'open')!;
    const inWait = (await tasksOf()).filter((t) => t.statusId === wait.id);
    expect(inWait).toHaveLength(1);
    const r = await c().post(`/api/statuses/${wait.id}/remove`, { opId: op(), targetStatusId: done.id });
    expect(r.data.moved).toBe(1);
    const moved = (await c().get(`/api/tasks/${inWait[0]!.id}`)).data as Task;
    expect(moved.statusId).toBe(done.id);
    expect(moved.completedAt).toBeTruthy();
    expect((await c().post(`/api/statuses/${done.id}/remove`, { opId: op(), targetStatusId: open.id })).status).toBe(200);
    expect((await c().post(`/api/statuses/${open.id}/remove`, { opId: op(), targetStatusId: open.id })).status).toBe(422);
  });

  it('Audit F04: Liste mit ID vom Browser, direkt danach die erste Aufgabe darin; ID nicht doppelt', async () => {
    const id = randomUUID();
    const r = await c().post(`/api/projects/${pid}/lists`, { opId: op(), id, name: 'Programm' });
    expect(r.status).toBe(201);
    expect(r.data.id).toBe(id);
    const task = await c().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Ablauf skizzieren', listId: id });
    expect(task.data.listId).toBe(id);
    expect((await c().post(`/api/projects/${pid}/lists`, { opId: op(), id, name: 'Doppelt' })).status).toBe(422);
    expect((await client(app, ben.cookie).post(`/api/projects/${otherPid}/lists`, { opId: op(), id, name: 'Fremd' })).status).toBe(422);
  });
});
