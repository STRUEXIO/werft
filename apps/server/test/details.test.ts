import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type Task = {
  id: string;
  title: string;
  listId: string;
  sectionId: string | null;
  parentId: string | null;
  completedAt: string | null;
  version: number;
  priority: number | null;
  labelIds: string[];
  subtaskCount: number;
  subtaskDone: number;
  checklistCount: number;
  checklistDone: number;
};

/**
 * Paket P8 „Aufgaben vertiefen“: Unteraufgaben (eine Ebene), Checklisten mit Aufwerten, Priorität, Labels,
 * Abschnitte in Listen, Fortschritt im Listenkopf. Zähler ändern die Version der Aufgabe nicht.
 */
dbDescribe('Aufgaben vertiefen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: { cookie: string; id: string };
  let ben: { cookie: string; id: string };
  let pid: string;
  let otherPid: string;
  const c = () => client(app, ana.cookie);
  const b = () => client(app, ben.cookie);
  const get = async (id: string) => (await c().get(`/api/tasks/${id}`)).data as Task;
  const mk = async (title: string, extra: Record<string, unknown> = {}) => (await c().post(`/api/projects/${pid}/tasks`, { opId: op(), title, ...extra })).data as Task;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await c().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    otherPid = (await b().post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Fremd' })).data.id;
  });

  it('Unteraufgaben: eine Ebene, nicht in der Liste, Zähler ohne Versionssprung', async () => {
    const parent = await mk('Busse organisieren');
    const s1 = await mk('Angebote einholen', { parentId: parent.id });
    const s2 = await mk('Vertrag unterschreiben', { parentId: parent.id });
    expect(s1.parentId).toBe(parent.id);
    expect((await c().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'zu tief', parentId: s1.id })).status).toBe(422);
    const list = (await c().get(`/api/projects/${pid}/tasks`)).data.items as Task[];
    expect(list.map((t) => t.title)).toEqual(['Busse organisieren']);
    const subs = (await c().get(`/api/tasks/${parent.id}/subtasks`)).data.items as Task[];
    expect(subs.map((t) => t.title)).toEqual(['Angebote einholen', 'Vertrag unterschreiben']);
    const done = (await c().get(`/api/projects/${pid}/snapshot`)).data.statuses.find((s: { category: string }) => s.category === 'done');
    await c().patch(`/api/tasks/${s1.id}`, { opId: op(), expectedVersion: s1.version, patch: { statusId: done.id } });
    const p = await get(parent.id);
    expect([p.subtaskCount, p.subtaskDone, p.version]).toEqual([2, 1, parent.version]);
    // Archivieren einer Unteraufgabe senkt den Zähler
    await c().del(`/api/tasks/${s2.id}`, { opId: op() });
    expect((await get(parent.id)).subtaskCount).toBe(1);
  });

  it('Checkliste: anlegen, abhaken, verschieben, aufwerten zur Unteraufgabe', async () => {
    const t = await mk('Material packen');
    const a = (await c().post(`/api/tasks/${t.id}/checklist`, { opId: op(), text: 'Zelte' })).data;
    const z = (await c().post(`/api/tasks/${t.id}/checklist`, { opId: op(), text: 'Kocher' })).data;
    const m = (await c().post(`/api/tasks/${t.id}/checklist`, { opId: op(), text: 'Planen', afterId: a.id })).data;
    let items = (await c().get(`/api/tasks/${t.id}/checklist`)).data.items;
    expect(items.map((i: { text: string }) => i.text)).toEqual(['Zelte', 'Planen', 'Kocher']);
    // Abhaken ohne Versionsprüfung (zwei Personen haken gleichzeitig ab)
    expect((await c().patch(`/api/checklist/${a.id}`, { opId: op(), expectedVersion: 99, patch: { done: true } })).status).toBe(200);
    expect((await c().patch(`/api/checklist/${a.id}`, { opId: op(), expectedVersion: 0, patch: { text: 'X' } })).status).toBe(409);
    await c().post(`/api/checklist/${z.id}/move`, { opId: op(), beforeId: a.id });
    items = (await c().get(`/api/tasks/${t.id}/checklist`)).data.items;
    expect(items.map((i: { text: string }) => i.text)).toEqual(['Kocher', 'Zelte', 'Planen']);
    let p = await get(t.id);
    expect([p.checklistCount, p.checklistDone, p.version]).toEqual([3, 1, t.version]);
    // Aufwerten: Text und Erledigt-Zustand bleiben, Punkt verschwindet; Wiederholung derselben opId ist idempotent
    const promoteOp = op();
    const r = await c().post(`/api/tasks/${t.id}/checklist/${a.id}/promote`, { opId: promoteOp });
    expect(r.status).toBe(201);
    expect([r.data.title, r.data.parentId, !!r.data.completedAt]).toEqual(['Zelte', t.id, true]);
    const again = await c().post(`/api/tasks/${t.id}/checklist/${a.id}/promote`, { opId: promoteOp });
    expect(again.data.id).toBe(r.data.id);
    p = await get(t.id);
    expect([p.checklistCount, p.checklistDone, p.subtaskCount, p.subtaskDone]).toEqual([2, 0, 1, 1]);
    expect((await c().del(`/api/checklist/${m.id}`, { opId: op() })).status).toBe(200);
    expect((await get(t.id)).checklistCount).toBe(1);
  });

  it('Priorität und Labels (als Delta, nur Labels des Projekts)', async () => {
    const t = await mk('Plakate drucken');
    const u = await c().patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { priority: 1 } });
    expect(u.data.priority).toBe(1);
    const dringend = (await c().post(`/api/projects/${pid}/labels`, { opId: op(), name: 'Dringend', color: 'red' })).data;
    const druck = (await c().post(`/api/projects/${pid}/labels`, { opId: op(), name: 'Druck', color: 'blue' })).data;
    const fremd = (await b().post(`/api/projects/${otherPid}/labels`, { opId: op(), name: 'Fremd', color: 'gray' })).data;
    expect((await c().post(`/api/projects/${pid}/labels`, { opId: op(), name: 'X', color: 'lila' })).status).toBe(400);
    let r = await c().patch(`/api/tasks/${t.id}/labels`, { opId: op(), add: [dringend.id, druck.id] });
    expect(r.data.labelIds.sort()).toEqual([dringend.id, druck.id].sort());
    expect((await c().patch(`/api/tasks/${t.id}/labels`, { opId: op(), add: [fremd.id] })).status).toBe(422);
    r = await c().patch(`/api/tasks/${t.id}/labels`, { opId: op(), remove: [druck.id] });
    expect(r.data.labelIds).toEqual([dringend.id]);
    const snap = (await c().get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.labels.map((l: { name: string }) => l.name).sort()).toEqual(['Dringend', 'Druck']);
    // Label umbenennen und löschen: Aufgaben verlieren nur die Zuordnung
    expect((await c().patch(`/api/labels/${dringend.id}`, { opId: op(), expectedVersion: dringend.version, patch: { name: 'Eilig' } })).data.name).toBe('Eilig');
    expect((await c().del(`/api/labels/${dringend.id}`, { opId: op() })).status).toBe(200);
    expect((await get(t.id)).labelIds).toEqual([]);
    // Fremdes Label: 404
    expect((await c().patch(`/api/labels/${fremd.id}`, { opId: op(), expectedVersion: 0, patch: { name: 'Y' } })).status).toBe(404);
  });

  it('Abschnitte: anlegen, Aufgaben einsortieren, verschieben, auflösen ohne Datenverlust', async () => {
    const listId = (await c().get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    const vorher = (await c().post(`/api/projects/${pid}/sections`, { opId: op(), listId, name: 'Vorher' })).data;
    const vorOrt = (await c().post(`/api/projects/${pid}/sections`, { opId: op(), listId, name: 'Vor Ort' })).data;
    const t = await mk('Anreise planen', { sectionId: vorher.id });
    expect(t.sectionId).toBe(vorher.id);
    const moved = (await c().post(`/api/tasks/${t.id}/move`, { opId: op(), expectedVersion: t.version, listId, sectionId: vorOrt.id })).data;
    expect(moved.sectionId).toBe(vorOrt.id);
    const sm = await c().post(`/api/sections/${vorOrt.id}/move`, { opId: op(), expectedVersion: vorOrt.version, beforeId: vorher.id });
    expect(sm.status).toBe(200);
    let snap = (await c().get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.sections.map((s: { name: string }) => s.name)).toEqual(['Vor Ort', 'Vorher']);
    expect((await c().patch(`/api/sections/${vorOrt.id}`, { opId: op(), expectedVersion: 0, patch: { name: 'Z' } })).status).toBe(409);
    const d = await c().del(`/api/sections/${vorOrt.id}`, { opId: op() });
    expect(d.data).toEqual({ moved: 1 });
    const after = await get(t.id);
    expect([after.id, after.sectionId, after.listId]).toEqual([t.id, null, listId]);
    snap = (await c().get(`/api/projects/${pid}/snapshot`)).data;
    expect(snap.sections.map((s: { name: string }) => s.name)).toEqual(['Vorher']);
    // Abschnitt aus einer anderen Liste geht nicht
    const other = (await c().post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Nachher' })).data;
    expect((await c().post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'x', listId: other.id, sectionId: vorher.id })).status).toBe(422);
  });

  it('Fortschritt im Listenkopf (offen/erledigt) aus dem Snapshot', async () => {
    const snap = (await c().get(`/api/projects/${pid}/snapshot`)).data;
    const first = snap.lists.find((l: { name: string | null }) => l.name !== 'Nachher');
    expect(typeof first.openCount).toBe('number');
    expect(typeof first.doneCount).toBe('number');
    const nachher = snap.lists.find((l: { name: string | null }) => l.name === 'Nachher');
    expect([nachher.openCount, nachher.doneCount]).toEqual([0, 0]);
  });

  it('Projektgrenzen: Ben sieht Checkliste, Abschnitte und Unteraufgaben von Anas Projekt nicht', async () => {
    const t = await mk('Geheim');
    const item = (await c().post(`/api/tasks/${t.id}/checklist`, { opId: op(), text: 'x' })).data;
    expect((await b().get(`/api/tasks/${t.id}/checklist`)).status).toBe(404);
    expect((await b().get(`/api/tasks/${t.id}/subtasks`)).status).toBe(404);
    expect((await b().patch(`/api/checklist/${item.id}`, { opId: op(), expectedVersion: 0, patch: { done: true } })).status).toBe(404);
    expect((await b().post(`/api/tasks/${t.id}/checklist/${item.id}/promote`, { opId: op() })).status).toBe(404);
    const sec = (await c().get(`/api/projects/${pid}/snapshot`)).data.sections[0];
    expect((await b().del(`/api/sections/${sec.id}`, { opId: op() })).status).toBe(404);
  });

  it('Mein Tag nennt bei Unteraufgaben die übergeordnete Aufgabe', async () => {
    const parent = await mk('Zeltlager');
    await mk('Heringe zählen', { parentId: parent.id, assigneeIds: [ana.id] });
    const d = (await c().get('/api/me/day?tz=Europe/Berlin')).data;
    const sub = d.items.find((x: { title: string }) => x.title === 'Heringe zählen');
    expect(sub.parentTitle).toBe('Zeltlager');
  });
});
