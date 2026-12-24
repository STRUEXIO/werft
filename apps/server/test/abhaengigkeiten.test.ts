import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; version: number; dependsOn: string[]; blockers: number };

/**
 * Paket P26: Abhängigkeiten („wartet auf“) – nur im Projekt, ohne Kreise, Zähler offener Vorgänger, Hinweis „kann jetzt
 * beginnen“, Gäste sehen nur Sichtbares, Duplizieren nimmt sie mit.
 */
dbDescribe('Abhängigkeiten', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  const T: Record<string, Task> = {};
  const as = (u: User) => client(app, u.cookie);
  const get = async (name: string) => (T[name] = (await as(ana).get(`/api/tasks/${T[name]!.id}`)).data);
  const deps = (name: string, add: string[], remove: string[] = []) =>
    as(ana).patch(`/api/tasks/${T[name]!.id}/dependencies`, { opId: op(), add: add.map((x) => T[x]!.id), remove: remove.map((x) => T[x]!.id) });
  const done = async (name: string, on = true) => {
    const t = await get(name);
    return as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { completed: on } });
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    for (const n of ['Aufbau', 'Zelte', 'Strom', 'Genehmigung', 'Fremd']) T[n] = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: n })).data;
    await as(ana).patch(`/api/tasks/${T['Aufbau']!.id}/assignees`, { opId: op(), add: [ben.id], remove: [] });
  });

  it('wartet auf: Zähler offener Vorgänger; nicht auf sich selbst, nicht über Projektgrenzen', async () => {
    const r = await deps('Aufbau', ['Zelte', 'Strom']);
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ blockers: 2 });
    expect([...r.data.dependsOn].sort()).toEqual([T['Zelte']!.id, T['Strom']!.id].sort());
    expect((await deps('Aufbau', ['Aufbau'])).status).toBe(422);
    const other = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Anderes' })).data.id;
    const x = (await as(ana).post(`/api/projects/${other}/tasks`, { opId: op(), title: 'X' })).data;
    expect((await as(ana).patch(`/api/tasks/${T['Aufbau']!.id}/dependencies`, { opId: op(), add: [x.id], remove: [] })).status).toBe(422);
  });

  it('keine Kreise – auch nicht über Umwege', async () => {
    expect((await deps('Zelte', ['Aufbau'])).status).toBe(422);
    expect((await deps('Strom', ['Genehmigung'])).status).toBe(200);
    const r = await deps('Genehmigung', ['Aufbau']);
    expect(r.status).toBe(422);
    expect(r.data.message).toMatch(/Kreis/);
  });

  it('Erledigen gibt frei: Zähler sinkt, bei null erfahren die Zuständigen „kann jetzt beginnen“', async () => {
    await done('Zelte');
    expect((await get('Aufbau')).blockers).toBe(1);
    let inbox = (await as(ben).get('/api/notifications')).data.items as { kind: string }[];
    expect(inbox.some((n) => n.kind === 'unblocked')).toBe(false);
    await done('Strom');
    expect((await get('Aufbau')).blockers).toBe(0);
    inbox = (await as(ben).get('/api/notifications')).data.items;
    expect(inbox.filter((n) => n.kind === 'unblocked')).toHaveLength(1);
    expect(inbox[0]).toMatchObject({ kind: 'unblocked', title: 'Aufbau' });
    // wieder öffnen: blockiert wieder
    await done('Strom', false);
    expect((await get('Aufbau')).blockers).toBe(1);
    // gelöschte Vorgängerin blockiert nicht mehr; Wiederherstellen blockiert wieder
    await as(ana).del(`/api/tasks/${T['Strom']!.id}`, { opId: op() });
    expect((await get('Aufbau')).blockers).toBe(0);
    await as(ana).post(`/api/tasks/${T['Strom']!.id}/restore`, { opId: op() });
    expect((await get('Aufbau')).blockers).toBe(1);
  });

  it('Details: beide Richtungen; entfernen', async () => {
    const d = (await as(ana).get(`/api/tasks/${T['Aufbau']!.id}/dependencies`)).data;
    expect(d.waitsFor.map((x: { title: string; completed: boolean }) => [x.title, x.completed])).toEqual([
      ['Zelte', true],
      ['Strom', false],
    ]);
    expect((await as(ana).get(`/api/tasks/${T['Strom']!.id}/dependencies`)).data).toMatchObject({ waitsFor: [{ title: 'Genehmigung' }], blocks: [{ title: 'Aufbau' }] });
    const r = await deps('Aufbau', [], ['Zelte']);
    expect(r.data.dependsOn).toEqual([T['Strom']!.id]);
  });

  it('Gast auf einer Aufgabe sieht keine verborgenen Vorgänger; Duplizieren nimmt Abhängigkeiten mit', async () => {
    const r = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'tara@extern.test', access: 'edit', wholeProject: false, taskIds: [T['Aufbau']!.id] });
    const acc = await client(app).post(`/api/invitations/${r.data.acceptUrl.split('/').pop()}/accept`, { name: 'Tara', password: 'geheim-1234' });
    const tara = { cookie: cookieFrom(acc.res), id: '' };
    const d = (await as(tara).get(`/api/tasks/${T['Aufbau']!.id}/dependencies`)).data;
    expect(d).toEqual({ waitsFor: [], blocks: [] });
    // Gast darf nichts Verborgenes als Vorgänger eintragen
    expect((await as(tara).patch(`/api/tasks/${T['Aufbau']!.id}/dependencies`, { opId: op(), add: [T['Fremd']!.id], remove: [] })).status).toBe(422);
    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Camp 2027' })).data;
    const rows = (await as(ana).get(`/api/projects/${copy.id}/table?state=all`)).data.items as { title: string; dependsOn: string[]; id: string }[];
    const aufbau = rows.find((x) => x.title === 'Aufbau')!;
    expect(aufbau.dependsOn.map((id) => rows.find((x) => x.id === id)?.title)).toEqual(['Strom']);
  });
});
