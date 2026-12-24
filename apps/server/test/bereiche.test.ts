import { randomUUID } from 'node:crypto';
import { keyBetween } from '@werft/domain';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/**
 * Paket P14 „Bereiche und Teams“: Bereiche anlegen (Leitung), Unterbereiche bis drei Ebenen, Team mit Rollen,
 * Bereichsleitung verwaltet ihren Bereich, Inhalte zuordnen (Listen, Ordner, Seiten, Themen), Auflösen ohne
 * Verlust, Projektgrenzen.
 */
dbDescribe('Bereiche', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: { cookie: string; id: string };
  let ben: { cookie: string; id: string };
  let cara: { cookie: string; id: string };
  let dora: { cookie: string; id: string };
  let pid: string;
  const as = (u: { cookie: string }) => client(app, u.cookie);
  const snapshot = async () => (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cara = await inviteNewUser(app, admin, ws, 'cara@werft.test');
    dora = await inviteNewUser(app, admin, ws, 'dora@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    for (const u of [ben, cara]) await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: u.id });
  });

  it('Allgemein lässt sich versioniert einordnen; Bereiche bleiben vor oder hinter ihm sortierbar', async () => {
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sortierung' })).data;
    await as(ana).post(`/api/projects/${p.id}/members`, { opId: op(), userId: ben.id });
    const a = (await as(ana).post(`/api/projects/${p.id}/areas`, { opId: op(), name: 'A' })).data;
    const b = (await as(ana).post(`/api/projects/${p.id}/areas`, { opId: op(), name: 'B' })).data;
    const child = (await as(ana).post(`/api/projects/${p.id}/areas`, { opId: op(), name: 'Kind', parentId: a.id })).data;
    const snap = () => as(ana).get(`/api/projects/${p.id}/snapshot`).then(r => r.data);
    const project = (await snap()).project;
    const position = keyBetween(a.position, b.position);
    const body = { opId: op(), expectedVersion: project.version, patch: { generalAreaPosition: position } };
    expect((await as(ben).patch(`/api/projects/${p.id}`, body)).status).toBe(403);
    expect((await as(ana).patch(`/api/projects/${p.id}`, { ...body, opId: op(), patch: { generalAreaPosition: 'kaputt' } })).status).toBe(422);
    expect((await as(ana).patch(`/api/projects/${p.id}`, body)).data.generalAreaPosition).toBe(position);
    expect((await as(ana).patch(`/api/projects/${p.id}`, { ...body, opId: op() })).status).toBe(409);
    const moved = await as(ana).post(`/api/areas/${b.id}/move`, { opId: op(), expectedVersion: b.version, parentId: null, beforeId: 'allgemein' });
    expect(moved.status).toBe(200);
    expect(moved.data.position > a.position && moved.data.position < position).toBe(true);
    const back = await as(ana).post(`/api/areas/${b.id}/move`, { opId: op(), expectedVersion: moved.data.version, parentId: null, beforeId: null });
    expect(back.status).toBe(200);
    expect(back.data.position > position).toBe(true);
    expect((await as(ana).post(`/api/areas/${child.id}/move`, { opId: op(), expectedVersion: child.version, parentId: a.id, beforeId: 'allgemein' })).status).toBe(422);
    expect((await snap()).areas.find((x: { id: string }) => x.id === child.id).parentId).toBe(a.id);
    expect((await snap()).project.generalAreaPosition).toBe(position);
  });

  it('Allgemein ausblenden ist eine versionierte Projekteinstellung ohne Inhalts- oder Rechteänderung', async () => {
    const p = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sammelansicht' })).data;
    await as(ana).post(`/api/projects/${p.id}/members`, { opId: op(), userId: ben.id });
    const task = (await as(ana).post(`/api/projects/${p.id}/tasks`, { opId: op(), title: 'Ohne Bereich' })).data;
    const snap = () => as(ana).get(`/api/projects/${p.id}/snapshot`).then(r => r.data);
    const before = await snap();
    expect(before.project.generalAreaHidden).toBe(false);
    const body = { opId: op(), expectedVersion: before.project.version, patch: { generalAreaHidden: true } };
    expect((await as(ben).patch(`/api/projects/${p.id}`, body)).status).toBe(403);
    const hidden = await as(ana).patch(`/api/projects/${p.id}`, body);
    expect(hidden.status).toBe(200);
    expect(hidden.data.generalAreaHidden).toBe(true);
    expect((await as(ana).patch(`/api/projects/${p.id}`, body)).data.version).toBe(hidden.data.version);
    expect((await as(ana).patch(`/api/projects/${p.id}`, { ...body, opId: op() })).status).toBe(409);
    expect((await snap()).lists).toEqual(before.lists);
    const readable = await as(ben).get(`/api/tasks/${task.id}`);
    expect(readable.status).toBe(200);
    expect(readable.data).toMatchObject({ id: task.id, title: 'Ohne Bereich', listId: task.listId });
    expect(before.lists.find((l: { id: string }) => l.id === task.listId).areaId).toBeNull();
    expect((await snap()).project.generalAreaHidden).toBe(true);
    expect((await as(ana).patch(`/api/projects/${p.id}`, { opId: op(), expectedVersion: hidden.data.version, patch: { generalAreaHidden: false } })).data.generalAreaHidden).toBe(false);
  });

  it('ohne Bereiche: Snapshot leer; Bereich anlegen nur Projektleitung, Anlegende leitet ihn', async () => {
    expect((await snapshot()).areas).toEqual([]);
    expect((await as(ben).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Technik' })).status).toBe(403);
    const opId = op();
    const r = await as(ana).post(`/api/projects/${pid}/areas`, { opId, name: 'Technik', color: '#2563eb' });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ name: 'Technik', parentId: null, color: '#2563eb', members: [{ userId: ana.id, role: 'lead' }] });
    expect((await as(ana).post(`/api/projects/${pid}/areas`, { opId, name: 'Technik', color: '#2563eb' })).data.id).toBe(r.data.id);
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Programm' });
    expect((await snapshot()).areas.map((a: { name: string }) => a.name)).toEqual(['Technik', 'Programm']);
  });

  it('Team: Bereichsleitung verwaltet ihren Bereich (Name, Team, Unterbereiche), nicht fremde', async () => {
    const [technik, programm] = (await snapshot()).areas;
    expect((await as(ana).put(`/api/areas/${technik.id}/members/${ben.id}`, { opId: op(), role: 'lead' })).data.members).toEqual([
      { userId: ana.id, role: 'lead' },
      { userId: ben.id, role: 'lead' },
    ]);
    expect((await as(ana).put(`/api/areas/${technik.id}/members/${dora.id}`, { opId: op(), role: 'member' })).status).toBe(422);
    const v = (await snapshot()).areas[0].version;
    expect((await as(ben).patch(`/api/areas/${technik.id}`, { opId: op(), expectedVersion: v, patch: { name: 'Technik & Bau' } })).data.name).toBe('Technik & Bau');
    expect((await as(ben).patch(`/api/areas/${programm.id}`, { opId: op(), expectedVersion: programm.version, patch: { name: 'X' } })).status).toBe(403);
    const sub = await as(ben).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Zelte', parentId: technik.id });
    expect(sub.status).toBe(201);
    await as(ben).put(`/api/areas/${technik.id}/members/${cara.id}`, { opId: op(), role: 'member' });
    // Mitglied (nicht Leitung) verwaltet nicht, kann aber selbst austreten
    expect((await as(cara).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Nein', parentId: technik.id })).status).toBe(403);
    expect((await as(cara).del(`/api/areas/${technik.id}/members/${cara.id}`, { opId: op() })).data.members.map((m: { userId: string }) => m.userId)).not.toContain(cara.id);
  });

  it('höchstens drei Ebenen; Verschieben ohne Zyklus', async () => {
    const all = (await snapshot()).areas;
    const zelte = all.find((a: { name: string }) => a.name === 'Zelte');
    const tief = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Großzelte', parentId: zelte.id })).data;
    expect((await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'zu tief', parentId: tief.id })).status).toBe(422);
    const technik = all.find((a: { name: string }) => a.name === 'Technik & Bau');
    expect((await as(ana).post(`/api/areas/${technik.id}/move`, { opId: op(), expectedVersion: technik.version, parentId: zelte.id })).status).toBe(422);
    const programm = all.find((a: { name: string }) => a.name === 'Programm');
    // Technik (3 Ebenen hoch) unter Programm wären 4 Ebenen
    expect((await as(ana).post(`/api/areas/${technik.id}/move`, { opId: op(), expectedVersion: technik.version, parentId: programm.id })).status).toBe(422);
    const moved = await as(ana).post(`/api/areas/${programm.id}/move`, { opId: op(), expectedVersion: programm.version, parentId: null, beforeId: technik.id });
    expect(moved.status).toBe(200);
    expect((await snapshot()).areas.filter((a: { parentId: string | null }) => !a.parentId).map((a: { name: string }) => a.name)).toEqual(['Programm', 'Technik & Bau']);
  });

  it('Inhalte zuordnen: Listen, Ordner, Seiten, Themen (alle im Projekt); fremde Bereiche abgelehnt', async () => {
    const technik = (await snapshot()).areas.find((a: { name: string }) => a.name === 'Technik & Bau');
    const list = await as(cara).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Aufbau', areaId: technik.id });
    expect(list.data).toMatchObject({ name: 'Aufbau', areaId: technik.id });
    const first = (await snapshot()).lists.find((l: { name: string | null }) => l.name === null);
    const assigned = await as(cara).put(`/api/lists/${first.id}/area`, { opId: op(), areaId: technik.id });
    expect(assigned.data).toMatchObject({ areaId: technik.id, name: 'Aufgaben' });
    const folder = await as(cara).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Pläne', areaId: technik.id });
    expect(folder.data.areaId).toBe(technik.id);
    const sub = await as(cara).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Alt', parentId: folder.data.id });
    expect((await as(cara).put(`/api/folders/${sub.data.id}/area`, { opId: op(), areaId: technik.id })).status).toBe(422);
    const page = await as(cara).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Aufbauplan', areaId: technik.id });
    expect(page.data.areaId).toBe(technik.id);
    const topic = await as(cara).post(`/api/projects/${pid}/topics`, { opId: op(), id: randomUUID(), title: 'Strom?', body: 'Wo ist Strom?', areaId: technik.id });
    expect(topic.data.areaId).toBe(technik.id);
    // Bereich aus einem anderen Projekt
    const other = (await as(dora).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Fremd' })).data.id;
    const foreign = (await as(dora).post(`/api/projects/${other}/areas`, { opId: op(), name: 'Fremd' })).data;
    expect((await as(cara).put(`/api/lists/${first.id}/area`, { opId: op(), areaId: foreign.id })).status).toBe(422);
    expect((await as(cara).get(`/api/projects/${other}/areas`)).status).toBe(404);
    expect((await as(cara).patch(`/api/areas/${foreign.id}`, { opId: op(), expectedVersion: 1, patch: { name: 'x' } })).status).toBe(404);
  });

  it('Auflösen: Inhalte und Unterbereiche eine Ebene nach oben, nichts geht verloren', async () => {
    const s = await snapshot();
    const technik = s.areas.find((a: { name: string }) => a.name === 'Technik & Bau');
    const zelte = s.areas.find((a: { name: string }) => a.name === 'Zelte');
    const list = await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Zeltliste', areaId: zelte.id });
    // Mitglied darf nicht auflösen
    expect((await as(cara).del(`/api/areas/${zelte.id}`, { opId: op() })).status).toBe(403);
    const d = await as(ben).del(`/api/areas/${zelte.id}`, { opId: op() });
    expect(d.data).toEqual({ id: zelte.id, parentId: technik.id });
    const after = await snapshot();
    expect(after.lists.find((l: { id: string }) => l.id === list.data.id).areaId).toBe(technik.id);
    expect(after.areas.find((a: { name: string }) => a.name === 'Großzelte').parentId).toBe(technik.id);
    // Oberste Ebene auflösen: nach „Allgemein“
    await as(ana).del(`/api/areas/${technik.id}`, { opId: op() });
    const end = await snapshot();
    expect(end.lists.every((l: { areaId: string | null }) => l.areaId === null || end.areas.some((a: { id: string }) => a.id === l.areaId))).toBe(true);
    expect(end.lists.find((l: { name: string }) => l.name === 'Aufbau').areaId).toBeNull();
    expect((await as(ana).get(`/api/projects/${pid}/topics`)).data.items[0].areaId).toBeNull();
    expect(end.areas.find((a: { name: string }) => a.name === 'Großzelte').parentId).toBeNull();
    // Wer das Projekt verlässt, verlässt auch die Teams
    const g = end.areas.find((a: { name: string }) => a.name === 'Großzelte');
    await as(ana).put(`/api/areas/${g.id}/members/${cara.id}`, { opId: op(), role: 'member' });
    const cm = end.members.find((m: { userId: string }) => m.userId === cara.id);
    await as(ana).del(`/api/projects/${pid}/members/${cara.id}`, { opId: op(), expectedVersion: cm.version });
    expect((await snapshot()).areas.find((a: { id: string }) => a.id === g.id).members.some((m: { userId: string }) => m.userId === cara.id)).toBe(false);
  });
});
