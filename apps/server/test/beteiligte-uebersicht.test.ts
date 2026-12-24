import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type TC = { taskId: string; contactId: string; name: string; roles: string[]; done: boolean };

/**
 * ADR 0227: Übersicht „Wer macht was“ mit Beteiligten ohne Konto – Beteiligte je Aufgabe (alle Rollen), Tabellenfilter
 * nach Kontakt/Rolle/„ohne“. Nur mit Personendaten-Recht; ohne Recht 403 bzw. Filter wirkungslos; Gäste nie; Teambereiche
 * bleiben verborgen.
 */
dbDescribe('Beteiligte an Aufgaben', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User; // Leitung
  let ben: User; // Mitglied mit Bearbeiten, ohne Personendaten-Freischaltung
  let pid: string;
  let kim: string;
  let lou: string;
  const t: Record<string, string> = {};
  const as = (u: User) => client(app, u.cookie);
  const role = (contactId: string, taskId: string, r: string) => as(ana).post(`/api/projects/${pid}/link-roles`, { opId: op(), id: randomUUID(), contactId, target: { kind: 'task', id: taskId }, role: r });
  const table = async (u: User, qs: string) => ((await as(u).get(`/api/projects/${pid}/table?${qs}`)).data.items as { title: string }[]).map((x) => x.title).sort();

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Vorstand' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['people'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    kim = (await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name: 'Kim Berger' })).data.contact.id;
    lou = (await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name: 'Lou Sommer' })).data.contact.id;
    for (const title of ['Kassenprüfung', 'Raum buchen', 'Einladung schreiben', 'Protokoll versenden']) t[title] = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title })).data.id;
    expect((await role(kim, t['Kassenprüfung']!, 'führt aus')).status).toBe(201);
    expect((await role(kim, t['Kassenprüfung']!, 'liefert')).status).toBe(201);
    expect((await role(lou, t['Kassenprüfung']!, 'prüft')).status).toBe(201);
    expect((await role(kim, t['Raum buchen']!, 'führt aus')).status).toBe(201);
    expect((await role(lou, t['Einladung schreiben']!, 'Führt aus')).status).toBe(201);
  });

  it('liefert je Aufgabe und Kontakt alle Rollen; erledigte Aufgaben markiert', async () => {
    const done = (await as(ana).get(`/api/tasks/${t['Raum buchen']}`)).data;
    await as(ana).patch(`/api/tasks/${t['Raum buchen']}`, { opId: op(), expectedVersion: done.version, patch: { completed: true } });
    const items = (await as(ana).get(`/api/projects/${pid}/task-contacts`)).data.items as TC[];
    const kas = items.filter((x) => x.taskId === t['Kassenprüfung']).map((x) => `${x.name}:${x.roles.join('+')}`).sort();
    expect(kas).toEqual(['Kim Berger:führt aus+liefert', 'Lou Sommer:prüft']);
    expect(items.find((x) => x.taskId === t['Raum buchen'])?.done).toBe(true);
    expect(items.some((x) => x.taskId === t['Protokoll versenden'])).toBe(false);
  });

  it('Tabelle filtert nach Kontakt, Rolle (ohne Groß-/Kleinschreibung) und „ohne Beteiligte“', async () => {
    expect(await table(ana, `state=all&contact=${kim}`)).toEqual(['Kassenprüfung', 'Raum buchen']);
    expect(await table(ana, `state=all&contact=${lou}&role=führt%20aus`)).toEqual(['Einladung schreiben']);
    expect(await table(ana, `state=all&role=FÜHRT%20AUS`)).toEqual(['Einladung schreiben', 'Kassenprüfung', 'Raum buchen']);
    expect(await table(ana, 'state=all&contact=none')).toEqual(['Protokoll versenden']);
  });

  it('ohne Personendaten-Recht: Liste 403, Filter wirkungslos (verrät nichts); nach Freischaltung sichtbar', async () => {
    expect((await as(ben).get(`/api/projects/${pid}/task-contacts`)).status).toBe(403);
    expect(await table(ben, `state=all&contact=${kim}`)).toEqual(['Einladung schreiben', 'Kassenprüfung', 'Protokoll versenden', 'Raum buchen']);
    await as(ana).put(`/api/projects/${pid}/people/access`, { opId: op(), userIds: [ben.id] });
    expect((await as(ben).get(`/api/projects/${pid}/task-contacts`)).status).toBe(200);
    expect(await table(ben, `state=all&contact=${kim}`)).toEqual(['Kassenprüfung', 'Raum buchen']);
  });

  it('Aufgaben in einem Teambereich ohne Zugang erscheinen nicht', async () => {
    const a = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Personal' })).data;
    await as(ana).patch(`/api/areas/${a.id}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    const list = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Personal' })).data;
    expect((await as(ana).put(`/api/lists/${list.id}/area`, { opId: op(), areaId: a.id })).status).toBe(200);
    const hidden = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Gespräch Kim', listId: list.id })).data.id;
    expect((await role(kim, hidden, 'führt aus')).status).toBe(201);
    const items = (await as(ben).get(`/api/projects/${pid}/task-contacts`)).data.items as TC[];
    expect(items.some((x) => x.taskId === hidden)).toBe(false);
    expect(await table(ben, `state=all&contact=${kim}`)).not.toContain('Gespräch Kim');
  });
});
