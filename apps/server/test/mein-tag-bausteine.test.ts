import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * 0.156 (ADR 0158): Mein Tag – Bausteine (Heute eingeplant, Wartet auf mich, Weiterarbeiten) mit den Rechten der
 * Projekte, Zeitzone der Person, Einstellungen je Konto (nie im Projekt).
 */
dbDescribe('Mein Tag: Bausteine und Einstellungen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  let intern: string;
  const TODAY = '2027-03-10';
  const as = (u: User) => client(app, u.cookie);
  const blocks = async (u: User, tz = 'Europe/Berlin', day = TODAY) => (await as(u).get(`/api/me/day/blocks?today=${day}&tz=${encodeURIComponent(tz)}`)).data;
  const event = async (title: string, when: object, extra: object = {}) => {
    const id = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id, title, when, ...extra })).status).toBe(201);
    return id;
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'resources'] } });
    const area = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Intern' })).data;
    await as(ana).patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    intern = area.id;
  });

  it('Einstellungen: Standard Fokus/Agenda/Wartet; je Konto gespeichert, ergänzt, ungültiges abgelehnt', async () => {
    const d = await blocks(ben);
    expect(d.prefs.blocks.filter((b: { on: boolean }) => b.on).map((b: { key: string }) => b.key)).toEqual(['focus', 'agenda', 'waiting']);
    const r = await as(ben).put('/api/me/day/prefs', { opId: op(), prefs: { blocks: [{ key: 'waiting', on: true }, { key: 'focus', on: true }, { key: 'focus', on: false }], compact: true, hiddenProjects: [pid] } });
    expect(r.status).toBe(200);
    expect(r.data.blocks.map((b: { key: string }) => b.key)).toEqual(['waiting', 'focus', 'agenda', 'recent', 'done']);
    expect((await blocks(ben)).prefs).toMatchObject({ compact: true, hiddenProjects: [pid] });
    // Ana bleibt unberührt; Projekt kennt keine Mein-Tag-Einstellung
    expect((await blocks(ana)).prefs.compact).toBe(false);
    expect((await as(ben).put('/api/me/day/prefs', { opId: op(), prefs: { blocks: [{ key: 'kaputt', on: true }], compact: false, hiddenProjects: [] } })).status).toBe(400);
    expect((await as(ben).get('/api/me/day/blocks?today=heute')).status).toBe(400);
  });

  it('0.205.0: Gruppierung und „Jetzt dran“ werden gespeichert; Standard nach Datum, ungültiger Tag abgelehnt', async () => {
    expect((await blocks(ana)).prefs).toMatchObject({ groupBy: 'date', current: null });
    const base = (await blocks(ana)).prefs;
    const cur = { taskId: '00000000-0000-4000-8000-000000000001', projectId: pid, day: '2027-03-10' };
    expect((await as(ana).put('/api/me/day/prefs', { opId: op(), prefs: { ...base, groupBy: 'project', current: cur } })).status).toBe(200);
    expect((await blocks(ana)).prefs).toMatchObject({ groupBy: 'project', current: cur });
    expect((await as(ana).put('/api/me/day/prefs', { opId: op(), prefs: { ...base, current: { ...cur, day: 'morgen' } } })).status).toBe(400);
    expect((await as(ana).put('/api/me/day/prefs', { opId: op(), prefs: { ...base, groupBy: 'irgendwie' } })).status).toBe(400);
  });

  it('Heute eingeplant: nur eigene (verantwortlich/beteiligt), nicht abgesagt/abgelehnt, sichtbar, Ortszeit der Person', async () => {
    const mine = await event('Abstimmung', { allDay: false, startDay: TODAY, startTime: '14:00', endTime: '15:00' }, { responsibleIds: [ben.id] });
    const allDay = await event('Messetage', { allDay: true, startDay: '2027-03-09', endDay: '2027-03-11' });
    await as(ana).put(`/api/events/${allDay}/attendees`, { opId: op(), set: [{ userId: ben.id, role: 'Standdienst' }] });
    await event('Fremd', { allDay: false, startDay: TODAY, startTime: '09:00', endTime: '10:00' }, { responsibleIds: [ana.id] });
    const geheim = await event('Personalrunde', { allDay: false, startDay: TODAY, startTime: '11:00', endTime: '12:00' }, { responsibleIds: [ben.id], areaId: intern });
    const abgesagt = await event('Abgesagt', { allDay: false, startDay: TODAY, startTime: '16:00', endTime: '17:00' }, { responsibleIds: [ben.id] });
    await as(ana).post(`/api/events/${abgesagt}/cancel`, { opId: op(), cancelled: true, reason: 'Krank' });
    const morgen = await event('Morgen', { allDay: false, startDay: '2027-03-11', startTime: '09:00', endTime: '10:00' }, { responsibleIds: [ben.id] });
    const shift = randomUUID();
    await as(ana).post(`/api/projects/${pid}/shifts`, { opId: op(), id: shift, title: 'Einlass', userId: ben.id, when: { startDay: TODAY, startTime: '08:00', endTime: '10:00' } });

    const d = await blocks(ben);
    expect(d.agenda.map((x: { id: string; startTime: string | null; role: string | null }) => [x.id, x.startTime, x.role])).toEqual([
      [allDay, null, 'Standdienst'],
      [shift, '08:00', null],
      [mine, '14:00', 'verantwortlich'],
    ]);
    expect(d.agenda.map((x: { id: string }) => x.id)).not.toContain(geheim);
    // andere Zeitzone: 14:00 Berlin = 13:00 London
    expect((await blocks(ben, 'Europe/London')).agenda.find((x: { id: string }) => x.id === mine).startTime).toBe('13:00');
    // morgen erscheint am nächsten Tag (Tageswechsel über `today`)
    expect((await blocks(ben, 'Europe/Berlin', '2027-03-11')).agenda.map((x: { id: string }) => x.id)).toEqual([allDay, morgen]);
    // Werkzeug aus: keine Termine daraus
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['resources'] } });
    expect((await blocks(ben)).agenda.map((x: { id: string }) => x.id)).toEqual([shift]);
    const p2 = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p2.version, patch: { tools: ['events', 'resources'] } });
  });

  it('Wartet auf mich: eigene Abnahmen und Entscheidungen; Weiterarbeiten aus allen Arbeitsgruppen', async () => {
    const list = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    const task = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Standplan', listId: list })).data.id;
    expect((await as(ana).post(`/api/projects/${pid}/approvals`, { opId: op(), id: randomUUID(), kind: 'task', targetId: task, approverId: ben.id })).status).toBe(201);
    const dq = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/decisions`, { opId: op(), id: dq, question: 'Standgröße?', responsibleId: ben.id, dueDate: '2027-03-12' })).status).toBe(201);
    const d = await blocks(ben);
    expect(d.waiting.map((x: { kind: string; title: string }) => [x.kind, x.title])).toEqual([
      ['decision', 'Standgröße?'],
      ['approval', 'Standplan'],
    ]);
    expect(d.waiting[1].target).toMatchObject({ kind: 'task', id: task });
    expect((await blocks(ana)).waiting).toEqual([]);
    await as(ben).post('/api/me/recent', { opId: op(), kind: 'task', id: task });
    expect((await blocks(ben)).recent.map((x: { id: string }) => x.id)).toEqual([task]);
  });
});
