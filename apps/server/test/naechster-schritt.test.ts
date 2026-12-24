import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; title: string; completedAt: string | null; version: number; listId: string; position: string; assigneeIds: string[]; dueDate: string | null };

/**
 * ADR 0115 (Nachprüfung 0.111 F06): „Abschließen und nächsten Schritt anlegen“ als EINE Operation – Ausgangsaufgabe
 * erledigt, Folgeaufgabe mit Titel/Zuständigen/Termin direkt darunter, Herkunft „Nächster Schritt zu“ in beide Richtungen.
 * Doppelklick (gleiche opId) legt nichts doppelt an; veraltete Version → Konflikt, nichts geschieht; Stufe nötig.
 */
dbDescribe('Nächster Schritt', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const open = async () => (await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items as Task[];

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Vertrieb' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
  });

  it('erledigt + Folgeaufgabe direkt darunter, mit Zuständiger und Termin; Herkunft beidseitig', async () => {
    const a = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Angebot verschicken' })).data as Task;
    await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Danach' });
    const opId = op();
    const r = await as(ana).post(`/api/tasks/${a.id}/next-step`, { opId, expectedVersion: a.version, title: 'Rückmeldung zum Angebot nachfragen', assigneeIds: [ben.id], dueDate: '2027-02-15' });
    expect(r.status).toBe(201);
    expect(r.data.task.completedAt).not.toBeNull();
    expect(r.data.next).toMatchObject({ title: 'Rückmeldung zum Angebot nachfragen', assigneeIds: [ben.id], dueDate: '2027-02-15', listId: a.listId });
    // gleiche opId (Doppelklick, Wiederholung): dieselbe Antwort, keine zweite Folgeaufgabe
    const again = await as(ana).post(`/api/tasks/${a.id}/next-step`, { opId, expectedVersion: a.version, title: 'Rückmeldung zum Angebot nachfragen', assigneeIds: [ben.id], dueDate: '2027-02-15' });
    expect(again.data.next.id).toBe(r.data.next.id);
    const titles = (await open()).map((x) => x.title);
    expect(titles).toEqual(['Rückmeldung zum Angebot nachfragen', 'Danach']);
    const fromNext = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${r.data.next.id}`)).data.items;
    expect(fromNext).toEqual([expect.objectContaining({ kind: 'task', id: a.id, relation: 'nextOf' })]);
    const fromA = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${a.id}`)).data.items;
    expect(fromA).toEqual([expect.objectContaining({ kind: 'task', id: r.data.next.id, relation: 'next' })]);
    // Ben wird benachrichtigt (zugewiesen)
    expect(JSON.stringify((await as(ben).get('/api/notifications')).data)).toContain('Rückmeldung zum Angebot');
  });

  it('veraltete Version: Konflikt, weder erledigt noch Folgeaufgabe; ohne Bearbeiten-Stufe 403', async () => {
    const b = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Vertrag prüfen' })).data as Task;
    await as(ana).patch(`/api/tasks/${b.id}`, { opId: op(), expectedVersion: b.version, patch: { title: 'Vertrag genau prüfen' } });
    const before = (await open()).length;
    const r = await as(ana).post(`/api/tasks/${b.id}/next-step`, { opId: op(), expectedVersion: b.version, title: 'Unterschrift einholen' });
    expect(r.status).toBe(409);
    expect((await open()).length).toBe(before);
    expect(((await as(ana).get(`/api/tasks/${b.id}`)).data as Task).completedAt).toBeNull();
    // Ben mit Stufe „Ausführen“
    const m = ((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members as { userId: string; version: number }[]).find((x) => x.userId === ben.id)!;
    await as(ana).patch(`/api/projects/${pid}/members/${ben.id}`, { opId: op(), expectedVersion: m.version, patch: { profile: { access: 'execute', onlyAssigned: false, ownCreated: false, material: true } } });
    const cur = (await as(ana).get(`/api/tasks/${b.id}`)).data as Task;
    expect((await as(ben).post(`/api/tasks/${b.id}/next-step`, { opId: op(), expectedVersion: cur.version, title: 'x' })).status).toBe(403);
  });
});
