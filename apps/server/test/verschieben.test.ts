import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; title: string; number: number; labelIds: string[]; assigneeIds: string[]; fields: Record<string, unknown>; parentId: string | null; completedAt: string | null };

/**
 * ADR 0123 (Nachprüfung 0.111 U02, Abnahme): zehn Aufgaben mit Unteraufgaben, Dateilink und eigenem Feld in ein anderes
 * Projekt; unzulässige Ziele; wiederholter Aufruf. Kein Verlust, kein Duplikat, keine unbeabsichtigte Freigabe.
 */
dbDescribe('Aufgaben in ein anderes Projekt verschieben', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let a: string;
  let b: string;
  let bList: string;
  let ten: Task[];
  let other: Task;
  let intern: string;
  const as = (u: User) => client(app, u.cookie);
  const snap = async (pid: string) => (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;
  const all = async (pid: string) => (await as(ana).get(`/api/projects/${pid}/table?state=all`)).data.items as Task[];

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    a = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe 2026' })).data.id;
    b = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe 2027' })).data.id;
    await as(ana).post(`/api/projects/${a}/members`, { opId: op(), userId: ben.id });
    bList = (await snap(b)).lists[0].id;
    for (const pid of [a, b]) {
      const p = (await as(ana).get(`/api/projects/${pid}`)).data;
      await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['files'] } });
    }
    // Felder und Labels: „Ort“ und „Druck“ gibt es in beiden, „Nur A“ und „Intern“ nur in A
    const ortA = (await as(ana).post(`/api/projects/${a}/fields`, { opId: op(), name: 'Ort', kind: 'text' })).data.id;
    const nurA = (await as(ana).post(`/api/projects/${a}/fields`, { opId: op(), name: 'Nur A', kind: 'number' })).data.id;
    await as(ana).post(`/api/projects/${b}/fields`, { opId: op(), name: 'Ort', kind: 'text' });
    const druckA = (await as(ana).post(`/api/projects/${a}/labels`, { opId: op(), name: 'Druck', color: 'red' })).data.id;
    const internL = (await as(ana).post(`/api/projects/${a}/labels`, { opId: op(), name: 'Intern', color: 'blue' })).data.id;
    await as(ana).post(`/api/projects/${b}/labels`, { opId: op(), name: 'Druck', color: 'red' });
    ten = [];
    for (let i = 1; i <= 10; i++) {
      const t = (await as(ana).post(`/api/projects/${a}/tasks`, { opId: op(), title: `Aufgabe ${i}`, labelIds: [druckA, internL], assigneeIds: [ana.id, ben.id] })).data as Task;
      await as(ana).post(`/api/projects/${a}/tasks`, { opId: op(), title: `Teil ${i}`, parentId: t.id });
      await as(ana).post(`/api/tasks/${t.id}/comments`, { opId: op(), body: `Notiz ${i}` });
      await as(ana).patch(`/api/tasks/${t.id}/fields`, { opId: op(), set: { [ortA]: 'Halle 7', [nurA]: 3 } });
      ten.push(t);
    }
    other = (await as(ana).post(`/api/projects/${a}/tasks`, { opId: op(), title: 'Bleibt hier' })).data;
    await as(ana).patch(`/api/tasks/${ten[0]!.id}/dependencies`, { opId: op(), add: [ten[1]!.id, other.id], remove: [] });
    // Dateilink
    const up = await Promise.resolve(app.request(`/api/projects/${a}/files?opId=${op()}`, { method: 'POST', headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': 'Plan.txt', 'x-werft-upload': '1' }, body: 'Plan' })).then((r) => r.json());
    await as(ana).put(`/api/files/${up.file.id}/links`, { opId: op(), taskId: ten[2]!.id, on: true });
    // vertraulicher Bereich mit eigener Liste
    const ar = (await as(ana).post(`/api/projects/${a}/areas`, { opId: op(), name: 'Intern' })).data;
    await as(ana).patch(`/api/areas/${ar.id}`, { opId: op(), expectedVersion: ar.version, patch: { visibility: 'team' } });
    intern = ar.id;
  });

  it('Vorschau nennt, was mitgeht, was zugeordnet wird und was entfällt – ohne etwas zu ändern', async () => {
    const r = await as(ana).post(`/api/projects/${a}/tasks/transfer`, { opId: op(), taskIds: ten.map((t) => t.id), targetProjectId: b, targetListId: bList, dryRun: true });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({
      blocked: [],
      wider: false,
      carried: { subtasks: 10, comments: 10 },
      labels: { kept: ['Druck'], dropped: ['Intern'] },
      fields: { kept: ['Ort'], dropped: ['Nur A'] },
      assignees: { kept: 10, dropped: [expect.any(String)] },
      dropped: { dependencies: 1, fileLinks: 1 },
    });
    expect(r.data.tasks).toHaveLength(10);
    expect((await all(a)).filter((t) => t.title.startsWith('Aufgabe'))).toHaveLength(10);
  });

  it('unzulässige Ziele: gleiches Projekt, fremde Liste, Ziel ohne Recht – nichts bewegt sich', async () => {
    const body = { taskIds: ten.map((t) => t.id), targetListId: bList };
    expect((await as(ana).post(`/api/projects/${a}/tasks/transfer`, { opId: op(), ...body, targetProjectId: a })).status).toBe(422);
    expect((await as(ana).post(`/api/projects/${a}/tasks/transfer`, { opId: op(), ...body, targetProjectId: b, targetListId: (await snap(a)).lists[0].id })).status).toBe(422);
    // Ben ist im Ziel kein Mitglied
    expect((await as(ben).post(`/api/projects/${a}/tasks/transfer`, { opId: op(), ...body, targetProjectId: b })).status).toBe(404);
    expect((await all(a)).filter((t) => t.title.startsWith('Aufgabe'))).toHaveLength(10);
  });

  it('verschieben: alles kommt an, nichts doppelt; Wiederholung liefert dasselbe; alter Schlüssel führt hin', async () => {
    const opId = op();
    const body = { opId, taskIds: ten.map((t) => t.id), targetProjectId: b, targetListId: bList };
    const r = await as(ana).post(`/api/projects/${a}/tasks/transfer`, body);
    expect(r.status).toBe(200);
    expect(r.data.moved).toBe(10);
    const again = await as(ana).post(`/api/projects/${a}/tasks/transfer`, body);
    expect(again.data).toEqual(r.data);
    const inB = await all(b);
    expect(inB.filter((t) => t.title.startsWith('Aufgabe'))).toHaveLength(10);
    const subs = await Promise.all(ten.map(async (t) => (await as(ana).get(`/api/tasks/${t.id}/subtasks`)).data.items as Task[]));
    expect(subs.flat().map((x) => x.title).sort()).toHaveLength(10);
    expect((await all(a)).map((t) => t.title)).toEqual(['Bleibt hier']);
    const first = inB.find((t) => t.id === ten[0]!.id)!;
    const sB = await snap(b);
    expect(first.labelIds).toEqual([sB.labels.find((l: { name: string }) => l.name === 'Druck').id]);
    expect(first.assigneeIds).toEqual([ana.id]);
    expect(Object.values(first.fields)).toEqual(['Halle 7']);
    expect((await as(ana).get(`/api/tasks/${first.id}/comments`)).data.items.map((c: { body: string }) => c.body)).toEqual(['Notiz 1']);
    // Abhängigkeit innerhalb der verschobenen bleibt, die zur bleibenden entfällt
    expect((await as(ana).get(`/api/tasks/${first.id}/dependencies`)).data.waitsFor.map((x: { title: string }) => x.title)).toEqual(['Aufgabe 2']);
    // alter Schlüssel
    const keyA = (await as(ana).get(`/api/projects/${a}`)).data.key;
    expect((await as(ana).get(`/api/keys/${keyA}-${ten[0]!.number}`)).data).toMatchObject({ projectId: b, taskId: first.id });
    // Ben (nur in A) sieht die verschobene Aufgabe nicht mehr
    expect((await as(ben).get(`/api/tasks/${first.id}`)).status).toBe(404);
    expect((await as(ben).get(`/api/keys/${keyA}-${ten[0]!.number}`)).status).toBe(404);
    // erneut mit neuer Kennung: nichts mehr da
    expect((await as(ana).post(`/api/projects/${a}/tasks/transfer`, { ...body, opId: op() })).status).toBe(404);
  });

  it('vertraulicher Bereich → offenes Ziel nur mit ausdrücklicher Bestätigung', async () => {
    const list = (await as(ana).post(`/api/projects/${a}/lists`, { opId: op(), id: randomUUID(), name: 'Verträge', areaId: intern })).data;
    const t = (await as(ana).post(`/api/projects/${a}/tasks`, { opId: op(), title: 'Vertrag prüfen', listId: list.id })).data;
    const body = { taskIds: [t.id], targetProjectId: b, targetListId: bList };
    expect((await as(ana).post(`/api/projects/${a}/tasks/transfer`, { opId: op(), ...body, dryRun: true })).data.wider).toBe(true);
    expect((await as(ana).post(`/api/projects/${a}/tasks/transfer`, { opId: op(), ...body })).status).toBe(422);
    expect((await as(ana).post(`/api/projects/${a}/tasks/transfer`, { opId: op(), ...body, allowWider: true })).status).toBe(200);
  });
});
