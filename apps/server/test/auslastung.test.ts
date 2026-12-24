import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { shiftPerDay } from '../src/modules/capacity/service.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * F11 (ADR 0289): Auslastung – Aufwand an Aufgaben (geteilt oder „alle voll“), Arbeitszeit und Abwesenheiten je
 * Person, Teamsicht für Admins und Recht „Auslastung planen“, Titel nur aus eigenen Projekten.
 */
dbDescribe('Auslastung (F11)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: User;
  let ws: string;
  let ana: User; // Leitung „Stadtfest“
  let ben: User; // Mitglied „Stadtfest“
  let cleo: User; // Teamplanung, kein Projektmitglied
  let p1: string;
  let list: string;
  const as = (u: User) => client(app, u.cookie);
  // Woche 7.–11.12.2026 (Mo–Fr), keine Feiertage
  const from = '2026-12-07';
  const to = '2026-12-11';
  const week = (u: User, extra = '') => as(u).get(`/api/workspaces/${ws}/capacity?from=${from}&to=${to}${extra}`);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ws = s.workspaceId;
    admin = { cookie: s.cookie, id: (await client(app, s.cookie).get('/api/me')).data.user.id };
    ana = await inviteNewUser(app, s.cookie, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, s.cookie, ws, 'ben@werft.test');
    cleo = await inviteNewUser(app, s.cookie, ws, 'cleo@werft.test');
    p1 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Stadtfest' })).data.id;
    await as(ana).post(`/api/projects/${p1}/members`, { opId: op(), userId: ben.id });
    list = (await as(ana).get(`/api/projects/${p1}/snapshot`)).data.lists[0].id;
  });

  const mk = async (title: string, extra: Record<string, unknown>) => {
    const { startDate, ...rest } = extra;
    const r = await as(ana).post(`/api/projects/${p1}/tasks`, { opId: op(), title, listId: list, ...rest });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    if (startDate) expect((await as(ana).patch(`/api/tasks/${r.data.id}`, { opId: op(), expectedVersion: r.data.version, patch: { startDate } })).status).toBe(200);
    return r.data.id as string;
  };

  it('ohne Einschalten: kein Aufwand, leere Auslastung; nur Admins schalten ein', async () => {
    const t = await mk('Probe', { dueDate: from, assigneeIds: [ben.id] });
    expect((await as(ana).get(`/api/tasks/${t}/effort`)).data).toMatchObject({ enabled: false, minutes: null, canEdit: true });
    expect((await as(ana).put(`/api/tasks/${t}/effort`, { opId: op(), minutes: 60, full: false })).status).toBe(400);
    expect((await week(ben)).data).toMatchObject({ enabled: false, people: [] });
    expect((await as(ana).put(`/api/workspaces/${ws}/capacity`, { opId: op(), on: true })).status).toBe(403);
    expect((await as(admin).put(`/api/workspaces/${ws}/capacity`, { opId: op(), on: true })).data).toEqual({ enabled: true });
  });

  it('Arbeitszeit und Abwesenheit pflegt jede Person selbst – nur die Art, kein Grund', async () => {
    const r = await as(ben).put('/api/me/work-pattern', { opId: op(), minutes: [480, 480, 480, 0, 0, 0, 0] });
    expect(r.data.pattern).toEqual([480, 480, 480, 0, 0, 0, 0]);
    const id = randomUUID();
    const a = await as(ben).post('/api/me/absences', { opId: op(), id, from: '2026-12-08', to: '2026-12-08', kind: 'half' });
    expect(a.status).toBe(201);
    expect(a.data.absences).toEqual([{ id, from: '2026-12-08', to: '2026-12-08', kind: 'half' }]);
    expect((await as(ben).post('/api/me/absences', { opId: op(), id: randomUUID(), from: '2026-12-09', to: '2026-12-08', kind: 'full' })).status).toBe(400);
    expect((await as(ben).post('/api/me/absences', { opId: op(), id: randomUUID(), from: '2026-12-08', to: '2026-12-08', kind: 'full', reason: 'krank' })).status).toBe(400);
    // fremde Abwesenheit löschen geht nicht
    await as(ana).del(`/api/me/absences/${id}`, { opId: op() });
    expect((await as(ben).get('/api/me/availability')).data.absences).toHaveLength(1);
  });

  it('Aufwand verteilt: geteilt, „alle voll“, ohne Start am Fälligkeitstag; frei und überplant', async () => {
    const split = await mk('Bühne planen', { startDate: from, dueDate: '2026-12-09', assigneeIds: [ben.id, ana.id] });
    const full = await mk('Abnahme Zelt', { dueDate: '2026-12-07', assigneeIds: [ben.id, ana.id] });
    expect((await as(ben).put(`/api/tasks/${split}/effort`, { opId: op(), minutes: 1080, full: false })).data).toMatchObject({ minutes: 1080, full: false });
    await as(ana).put(`/api/tasks/${full}/effort`, { opId: op(), minutes: 240, full: true });
    const me = (await week(ben)).data;
    expect(me.scope).toBe('self');
    expect(me.people).toHaveLength(1);
    const b = me.people[0];
    // verfügbar: 8 + 4 (halber Tag) + 8 = 20 h; geplant: 18/2 = 9 h über 3 Tage + 4 h voll = 13 h
    expect(b.available).toBe(1200);
    expect(b.planned).toBe(780);
    expect(b.remaining).toBe(420);
    expect(b.days[0]).toEqual({ day: from, available: 480, planned: 180 + 240 });
    expect(b.items.map((i: { title: string }) => i.title)).toEqual(['Bühne planen', 'Abnahme Zelt']);
    // weitere 8 h → überplant
    const more = await mk('Technik', { dueDate: '2026-12-08', assigneeIds: [ben.id] });
    await as(ana).put(`/api/tasks/${more}/effort`, { opId: op(), minutes: 480, full: false });
    expect((await week(ben)).data.people[0].remaining).toBe(-60);
  });

  it('ohne Arbeitszeit ist die Verfügbarkeit „nicht bekannt“, nie frei', async () => {
    const a = (await week(ana)).data.people[0];
    expect(a.available).toBeNull();
    expect(a.remaining).toBeNull();
    expect(a.planned).toBe(540 + 240);
  });

  it('Teamsicht: Admin und Recht „Auslastung planen“; Titel nur aus eigenen Projekten', async () => {
    expect((await as(cleo).get(`/api/workspaces/${ws}/capacity-viewers`)).status).toBe(403);
    await as(admin).put(`/api/workspaces/${ws}/capacity-viewers/${cleo.id}`, { opId: op() });
    const team = (await week(cleo)).data;
    expect(team.scope).toBe('team');
    const b = team.people.find((p: { userId: string }) => p.userId === ben.id);
    expect(b.planned).toBe(1260);
    expect(b.items.every((i: { title: string | null; projectName: string }) => i.title === null && i.projectName === 'Stadtfest')).toBe(true);
    // Admin ohne Projektmitgliedschaft sieht ebenfalls keine Titel
    const adm = (await week(admin)).data.people.find((p: { userId: string }) => p.userId === ben.id);
    expect(adm.items[0].title).toBeNull();
    // offene Punkte: ohne Termin, ohne Zuständige
    const noDue = await mk('Irgendwann', { assigneeIds: [ben.id] });
    const nobody = await mk('Niemand', { dueDate: '2026-12-10' });
    await as(ana).put(`/api/tasks/${noDue}/effort`, { opId: op(), minutes: 120, full: false });
    await as(ana).put(`/api/tasks/${nobody}/effort`, { opId: op(), minutes: 60, full: false });
    const open = (await week(cleo)).data.open;
    expect(open.noDue).toEqual([{ id: noDue, title: null, projectName: 'Stadtfest', minutes: 120 }]);
    expect(open.noAssignee.map((x: { id: string }) => x.id)).toEqual([nobody]);
    const own = (await week(ben)).data.open;
    expect(own.noDue[0]).toMatchObject({ id: noDue, title: 'Irgendwann' });
    expect(own.noAssignee).toEqual([]);
    // Recht endet mit Entzug
    await as(admin).del(`/api/workspaces/${ws}/capacity-viewers/${cleo.id}`, { opId: op() });
    expect((await week(cleo)).data.scope).toBe('self');
  });

  it('Aufwand entfernen; Zeitraum begrenzt', async () => {
    const t = await mk('Weg damit', { dueDate: from, assigneeIds: [ben.id] });
    await as(ana).put(`/api/tasks/${t}/effort`, { opId: op(), minutes: 30, full: true });
    expect((await as(ana).put(`/api/tasks/${t}/effort`, { opId: op(), minutes: null, full: true })).data).toMatchObject({ minutes: null, full: false });
    expect((await as(ben).get(`/api/workspaces/${ws}/capacity?from=2026-01-01&to=2026-12-31`)).status).toBe(400);
  });

  it('Outlook „Abwesend“ zählt als Abwesenheit (nur Tag und Art), abschaltbar', async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    const { addDays, todayIn } = await import('@werft/domain');
    const conn = randomUUID();
    await db.insert(schema.planConnection).values({ id: conn, userId: ben.id, provider: 'microsoft', identity: 'ben@contoso', name: 'Outlook', account: 'ben@contoso', secret: 'x' });
    const soon = addDays(todayIn('Europe/Berlin'), 40);
    const occ = (o: Record<string, unknown>) => ({ key: randomUUID(), uid: null, recurrenceKey: null, title: 'Urlaub Mallorca', start: null, end: null, startDay: null, endDay: null, busy: true, cancelled: false, declined: false, location: null, url: null, zone: 'Europe/Berlin', ...o });
    await db.insert(schema.planSource).values({
      id: randomUUID(), connectionId: conn, externalId: 'cal', name: 'Kalender', enabled: true,
      occurrences: [
        occ({ startDay: '2026-12-09', endDay: '2026-12-10', away: true }),
        occ({ start: '2026-12-07T08:00:00Z', end: '2026-12-07T11:00:00Z', away: true }),
        occ({ startDay: '2026-12-08', endDay: '2026-12-09' }),
        occ({ startDay: soon, endDay: addDays(soon, 1), away: true }),
      ],
    });
    // Mo 3 h abwesend → halber Tag (4 h), Di halber Tag (eigene), Mi ganz → 4 + 4 + 0
    const b = (await week(ben)).data.people[0];
    expect(b.available).toBe(480);
    const av = (await as(ben).get('/api/me/availability')).data;
    expect(av).toMatchObject({ fromCalendar: true, calendarConnected: true });
    expect(av.calendarAbsences).toContainEqual({ day: soon, kind: 'full' });
    expect(JSON.stringify(av)).not.toContain('Mallorca');
    await as(ben).put('/api/me/work-pattern', { opId: op(), minutes: [480, 480, 480, 0, 0, 0, 0], fromCalendar: false });
    expect((await week(ben)).data.people[0].available).toBe(1200);
    expect((await as(ben).get('/api/me/availability')).data).toMatchObject({ fromCalendar: false, calendarAbsences: [] });
  });

  it('Dienste zählen je Ortstag', () => {
    const r = shiftPerDay(new Date('2026-12-07T21:00:00Z'), new Date('2026-12-08T01:00:00Z'), 'Europe/Berlin');
    expect(r).toEqual({ '2026-12-07': 120, '2026-12-08': 120 });
  });
});
