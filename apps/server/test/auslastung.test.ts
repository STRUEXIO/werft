import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { shiftPerDay } from '../src/modules/capacity/service.js';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * F11 (ADR 0289): Load – Expenditure on tasks (shared or “all full”), working time and absences per person,
 * team view for admins and right “Planning load”, titles only from own projects.
 */
dbDescribe('Loading rate (F11)', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: User;
  let ws: string;
  let ana: User; // Head of “Stadtfest”
  let ben: User; // Member of the “Stadtfest”
  let cleo: User; // Team planning, not a project member
  let p1: string;
  let list: string;
  const as = (u: User) => client(app, u.cookie);
  // Week 7–11.12.2026 (Mo–Fr), no public holidays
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

  it('without switching on: no effort, empty load; only admins turn on', async () => {
    const t = await mk('Probe', { dueDate: from, assigneeIds: [ben.id] });
    expect((await as(ana).get(`/api/tasks/${t}/effort`)).data).toMatchObject({ enabled: false, minutes: null, canEdit: true });
    expect((await as(ana).put(`/api/tasks/${t}/effort`, { opId: op(), minutes: 60, full: false })).status).toBe(400);
    expect((await week(ben)).data).toMatchObject({ enabled: false, people: [] });
    expect((await as(ana).put(`/api/workspaces/${ws}/capacity`, { opId: op(), on: true })).status).toBe(403);
    expect((await as(admin).put(`/api/workspaces/${ws}/capacity`, { opId: op(), on: true })).data).toEqual({ enabled: true });
  });

  it('Working hours and absences are the responsibility of each person – only the kind, not the reason', async () => {
    const r = await as(ben).put('/api/me/work-pattern', { opId: op(), minutes: [480, 480, 480, 0, 0, 0, 0] });
    expect(r.data.pattern).toEqual([480, 480, 480, 0, 0, 0, 0]);
    const id = randomUUID();
    const a = await as(ben).post('/api/me/absences', { opId: op(), id, from: '2026-12-08', to: '2026-12-08', kind: 'half' });
    expect(a.status).toBe(201);
    expect(a.data.absences).toEqual([{ id, from: '2026-12-08', to: '2026-12-08', kind: 'half' }]);
    expect((await as(ben).post('/api/me/absences', { opId: op(), id: randomUUID(), from: '2026-12-09', to: '2026-12-08', kind: 'full' })).status).toBe(400);
    expect((await as(ben).post('/api/me/absences', { opId: op(), id: randomUUID(), from: '2026-12-08', to: '2026-12-08', kind: 'full', reason: 'krank' })).status).toBe(400);
    // Deleting a foreign absence is not possible
    await as(ana).del(`/api/me/absences/${id}`, { opId: op() });
    expect((await as(ben).get('/api/me/availability')).data.absences).toHaveLength(1);
  });

  it('projects workload on the proposed date only for capacity viewers without changing assignments', async () => {
    const root = await mk('Gate', { dueDate: '2026-12-01' });
    const child = await mk('Review', { dueDate: '2026-12-02', assigneeIds: [ben.id] });
    expect((await as(ana).patch(`/api/tasks/${child}/dependencies`, { opId: op(), add: [root], remove: [] })).status).toBe(200);
    expect((await as(ana).put(`/api/tasks/${child}/effort`, { opId: op(), minutes: 300, full: false })).status).toBe(200);
    const preview = async (dueDate: string) => {
      const r = await as(ana).post(`/api/projects/${p1}/schedule/preview`, { taskId: root, dueDate, workdays: true });
      expect(r.status).toBe(200);
      return r.data.pressure;
    };
    expect(await preview(from)).toBeUndefined();
    const grant = `/api/workspaces/${ws}/capacity-viewers/${ana.id}`;
    await as(admin).put(grant, { opId: op() });
    try {
      expect((await preview(from)).items).toEqual([{ name: expect.any(String), taskId: child, day: '2026-12-08', count: 1 }]);
      expect((await preview('2026-12-08')).items).toEqual([]);
      expect((await preview('2026-12-09')).items[0].day).toBe('2026-12-10');
      expect((await as(ana).get(`/api/tasks/${child}`)).data.dueDate).toBe('2026-12-02');
    } finally {
      await as(admin).del(grant, { opId: op() });
    }
    expect(await preview(from)).toBeUndefined();
  });

  it('Effort distributed: shared, “all full”, without start on the due date; free and overscheduled', async () => {
    const split = await mk('Bühne planen', { startDate: from, dueDate: '2026-12-09', assigneeIds: [ben.id, ana.id] });
    const full = await mk('Abnahme Zelt', { dueDate: '2026-12-07', assigneeIds: [ben.id, ana.id] });
    expect((await as(ben).put(`/api/tasks/${split}/effort`, { opId: op(), minutes: 1080, full: false })).data).toMatchObject({ minutes: 1080, full: false });
    await as(ana).put(`/api/tasks/${full}/effort`, { opId: op(), minutes: 240, full: true });
    const me = (await week(ben)).data;
    expect(me.scope).toBe('self');
    expect(me.people).toHaveLength(1);
    const b = me.people[0];
    // available: 8 + 4 (half day) + 8 = 20 h; scheduled: 18/2 = 9 h over 3 days + 4 h full = 13 h
    expect(b.available).toBe(1200);
    expect(b.planned).toBe(780);
    expect(b.remaining).toBe(420);
    expect(b.days[0]).toEqual({ day: from, available: 480, planned: 180 + 240 });
    expect(b.items.map((i: { title: string }) => i.title)).toEqual(['Bühne planen', 'Abnahme Zelt']);
    // Another 8 hours overscheduled
    const more = await mk('Technik', { dueDate: '2026-12-08', assigneeIds: [ben.id] });
    await as(ana).put(`/api/tasks/${more}/effort`, { opId: op(), minutes: 480, full: false });
    expect((await week(ben)).data.people[0].remaining).toBe(-60);
  });

  it('without working time, the availability is "not known", never free', async () => {
    const a = (await week(ana)).data.people[0];
    expect(a.available).toBeNull();
    expect(a.remaining).toBeNull();
    expect(a.planned).toBe(540 + 240);
  });

  it('Team view: Admin and law “planning utilization”; titles only from own projects', async () => {
    expect((await as(cleo).get(`/api/workspaces/${ws}/capacity-viewers`)).status).toBe(403);
    await as(admin).put(`/api/workspaces/${ws}/capacity-viewers/${cleo.id}`, { opId: op() });
    const team = (await week(cleo)).data;
    expect(team.scope).toBe('team');
    const b = team.people.find((p: { userId: string }) => p.userId === ben.id);
    expect(b.planned).toBe(1260);
    expect(b.items.every((i: { title: string | null; projectName: string }) => i.title === null && i.projectName === 'Stadtfest')).toBe(true);
    // Admin without project membership also does not see titles
    const adm = (await week(admin)).data.people.find((p: { userId: string }) => p.userId === ben.id);
    expect(adm.items[0].title).toBeNull();
    // open points: without event, without responsible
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
    // Right ends with withdrawal
    await as(admin).del(`/api/workspaces/${ws}/capacity-viewers/${cleo.id}`, { opId: op() });
    expect((await week(cleo)).data.scope).toBe('self');
  });

  it('restricts team leadership to anonymous workload totals for the appointed team', async () => {
    const id = randomUUID();
    const path = `/api/workspaces/${ws}/teams`;
    const save = (memberIds: string[], expectedVersion: number, extra = {}) => as(admin).put(path, {
      opId: op(), id, name: 'Production', memberIds, projectIds: [], expectedVersion, ...extra,
    });
    const lead = { leadId: cleo.id };
    const people = [ben.id, cleo.id];
    expect((await save([ben.id], 0, lead)).status).toBe(400);
    expect((await save(people, 0, lead)).status).toBe(200);
    const query = '&led=' + id;
    expect((await week(ben, query)).status).toBe(404);
    expect((await week(cleo, '&led=' + randomUUID())).status).toBe(404);
    expect((await week(cleo, query + '&team=' + id)).status).toBe(404);
    const self = (await week(cleo)).data;
    expect(self.scope).toBe('self');
    expect(self.ledTeams).toEqual([{ id, name: 'Production' }]);
    expect(self.people).toHaveLength(1);
    const data = (await week(cleo, query)).data;
    expect(data.scope).toBe('led');
    expect(data.people.map((p: { userId: string }) => p.userId).sort()).toEqual([...people].sort());
    expect(data.people.find((p: { userId: string }) => p.userId === ben.id).planned).toBeGreaterThan(0);
    expect(data.people.every((p: { items: unknown[] }) => !p.items.length)).toBe(true);
    expect(data.open).toEqual({ noDue: [], noAssignee: [] });
    expect(JSON.stringify(data)).not.toContain('Stadtfest');
    expect(JSON.stringify(data)).not.toContain(p1);
    expect((await as(cleo).get(`/api/projects/${p1}/snapshot`)).status).toBe(404);
    expect((await as(cleo).get(`/api/workspaces/${ws}/capacity/drafts`)).status).toBe(403);
    expect((await save(people, 1)).data.leadId).toBe(cleo.id);
    expect((await save([ben.id], 2)).data.leadId).toBeNull();
    expect((await week(cleo, query)).status).toBe(404);
    expect((await save(people, 3)).data.leadId).toBeNull();
    expect((await save(people, 4, lead)).status).toBe(200);
    expect((await save(people, 5, { archived: true })).data.leadId).toBeNull();
    expect((await week(cleo, query)).status).toBe(404);
  });

  it('Remove effort; time limited', async () => {
    const t = await mk('Weg damit', { dueDate: from, assigneeIds: [ben.id] });
    await as(ana).put(`/api/tasks/${t}/effort`, { opId: op(), minutes: 30, full: true });
    expect((await as(ana).put(`/api/tasks/${t}/effort`, { opId: op(), minutes: null, full: true })).data).toMatchObject({ minutes: null, full: false });
    expect((await as(ben).get(`/api/workspaces/${ws}/capacity?from=2026-01-01&to=2026-12-31`)).status).toBe(400);
  });

  it('Outlook “Away” counts as absence (day and type only), disabled', async () => {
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
    // Mo 3 h absent → half day (4 h), half day (own), Mi all → 4 + 4 + 0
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

  it('keeps scenarios private and unbooked, requires both grants and handles retries', async () => {
    const path = `/api/workspaces/${ws}/capacity/drafts`;
    const grant = `/api/workspaces/${ws}/capacity-viewers/${ana.id}`;
    const body = { opId: op(), projectId: p1, role: 'Designer', week: from, minutes: 720 };
    expect((await as(ana).get(path)).status).toBe(403);
    await as(admin).put(grant, { opId: op() });
    const before = (await week(ana)).data.people;
    expect((await as(ana).post(path, { ...body, opId: op(), week: to })).status).toBe(400);
    expect((await as(ana).post(path, { ...body, opId: op(), minutes: 1 })).status).toBe(400);
    const saved = await as(ana).post(path, body);
    expect(saved.status).toBe(200);
    expect((await as(ana).post(path, body)).data.id).toBe(saved.data.id);
    expect((await as(ana).get(path)).data.drafts).toEqual([{ converted: 0, state: 'private', revision: 0, alternative: null, teamId: null, teamName: null, id: saved.data.id, projectId: p1, role: 'Designer', week: from, minutes: 720 }]);
    expect((await week(ana)).data.people).toEqual(before);
    expect((await as(admin).get(path)).data.drafts).toEqual([]);
    expect((await as(admin).post(path, { ...body, opId: op() })).status).toBe(404);
    const item = path + '/' + saved.data.id;
    expect((await as(admin).del(item, { opId: op() })).status).toBe(404);
    await as(admin).del(grant, { opId: op() });
    expect((await as(ana).get(path)).status).toBe(403);
    expect((await as(ana).del(item, { opId: op() })).status).toBe(403);
    await as(admin).put(grant, { opId: op() });
    expect((await as(ana).del(item, { opId: op() })).status).toBe(200);
    expect((await as(ana).get(path)).data.drafts).toEqual([]);
  });

  it('requires both grants and prices alternative weeks without disclosing rates or changing load', async () => {
    const path = `/api/workspaces/${ws}/capacity/forecast`;
    const grant = `/api/workspaces/${ws}/capacity-viewers/${ana.id}`;
    const body = { projectId: p1, personId: null, minutes: 75, week: from, weeks: 4 };
    const before = (await week(ana)).data.people;
    expect((await as(admin).post(path, body)).status).toBe(404);
    await as(admin).del(grant, { opId: op() });
    expect((await as(ana).post(path, body)).status).toBe(403);
    await as(admin).put(grant, { opId: op() });
    expect((await as(ana).post(path, { ...body, weeks: 14 })).status).toBe(400);
    expect((await as(ana).post(path, { ...body, personId: randomUUID() })).status).toBe(404);
    const rate = (userId: string | null, cents: number, validTo: string) => as(ana).post(`/api/projects/${p1}/time-rates`,
      { opId: op(), id: randomUUID(), userId, cents, validFrom: from, validTo });
    expect((await rate(null, 6001, '2026-12-23')).status).toBe(201);
    expect((await rate(ben.id, 8002, '2026-12-16')).status).toBe(201);
    const project = await as(ana).post(path, body);
    expect(project.data.alternatives[0].estimate).toEqual({ low: 7501, high: 7501, basis: 'standard' });
    const result = await as(ana).post(path, { ...body, personId: ben.id });
    expect(result.data.alternatives).toEqual([
      { week: from, estimate: { low: 10003, high: 10003, basis: 'personal' } },
      { week: '2026-12-14', estimate: { low: 7501, high: 10003, basis: 'mixed' } },
      { week: '2026-12-21', estimate: null },
      { week: '2026-12-28', estimate: null },
    ]);
    expect((await week(ana)).data.people).toEqual(before);
  });

  it('shares only selected demand fields and checks both sides on every transition', async () => {
    const path = `/api/workspaces/${ws}/capacity`;
    const teamId = randomUUID();
    const appoint = async (leadId: string | null, expectedVersion: number) => {
      const result = await as(admin).put(`/api/workspaces/${ws}/teams`, { opId: op(), expectedVersion, id: teamId,
        name: 'Design', leadId, memberIds: [cleo.id, ben.id], projectIds: [] });
      expect(result.status).toBe(200);
    };
    await appoint(cleo.id, 0);
    const list = path + '/requests/' + teamId;
    const create = async () => (await as(ana).post(path + '/drafts', {
      opId: op(), projectId: p1, week: from, role: 'Designer', minutes: 720,
    })).data.id;
    const send = async (id: string) => {
      const body = { opId: op(), id, action: 'send', teamId, revision: 0 };
      for (let i = 0; i < 2; i++) expect((await as(ana).post(path + '/requests', body)).status).toBe(200);
    };
    const decide = (u: User, id: string, action: string, revision: number, extra = {}) =>
      as(u).post(path + '/requests', { opId: op(), id, action, revision, ...extra });
    const id = await create();
    expect((await as(cleo).get(list)).data.items).toEqual([]);
    await send(id);
    expect((await as(ana).del(path + '/drafts/' + id, { opId: op() })).status).toBe(404);
    expect((await as(cleo).get(list)).data.items).toEqual([{ converted: 0, id, role: 'Designer', minutes: 720, week: from, state: 'pending', alternative: null, revision: 1 }]);
    expect((await as(ben).get(list)).status).toBe(404);
    expect((await decide(ana, id, 'approve', 1)).status).toBe(404);
    await appoint(ben.id, 1);
    expect((await decide(cleo, id, 'approve', 1)).status).toBe(404);
    expect((await decide(ben, id, 'suggest', 1, { week: from })).status).toBe(400);
    expect((await decide(ben, id, 'suggest', 1, { week: '2026-12-14' })).status).toBe(200);
    expect((await decide(ana, id, 'accept', 1)).status).toBe(409);
    await appoint(null, 2);
    expect((await decide(ana, id, 'accept', 2)).status).toBe(404);
    await appoint(ben.id, 3);
    expect((await decide(ana, id, 'accept', 2)).status).toBe(200);
    expect((await as(ben).get(list)).data.items[0]).toMatchObject({ state: 'approved', alternative: '2026-12-14' });
    const slot = { personId: ben.id };
    expect((await decide(ana, id, 'reserve', 3, slot)).status).toBe(404);
    expect((await decide(ben, id, 'reserve', 3, { personId: ana.id })).status).toBe(404);
    const balance = async () => (await as(ben).get(path + '?from=2026-12-14&to=2026-12-20')).data.people.find((p: { userId: string }) => p.userId === ben.id);
    // B01: 24 booked hours plus 12 requested exceed a 32-hour week by four.
    await as(ben).put('/api/me/work-pattern', { opId: op(), minutes: [480, 480, 480, 480, 0, 0, 0] });
    const booked = await mk('Existing allocation', { startDate: '2026-12-14', dueDate: '2026-12-16', assigneeIds: [ben.id] });
    const effort = (minutes: number | null) => as(ana).put('/api/tasks/' + booked + '/effort', { opId: op(), minutes, full: true });
    expect((await effort(1440)).status).toBe(200);
    const before = await balance();
    expect(before).toMatchObject({ available: 1920, planned: 1440, remaining: 480 });
    expect(before.reserved ?? 0).toBe(0);
    expect((await decide(ben, id, 'reserve', 3, slot)).status).toBe(409);
    expect(await balance()).toEqual(before);
    expect((await effort(null)).status).toBe(200);
    await as(ben).put('/api/me/work-pattern', { opId: op(), minutes: [480, 240, 0, 0, 0, 0, 0] });
    const rival = await create();
    await send(rival);
    await decide(ben, rival, 'suggest', 1, { week: '2026-12-14' });
    await decide(ana, rival, 'accept', 2);
    const race = await Promise.all([id, rival].map(key => decide(ben, key, 'reserve', 3, slot)));
    expect(race.map(r => r.status).sort()).toEqual([200, 409]);
    const [winner, loser] = race[0]!.status === 200 ? [id, rival] : [rival, id];
    expect(await balance()).toMatchObject({ reserved: 720, planned: 720, remaining: 0 });
    expect(JSON.stringify((await as(ana).get(path + '/drafts')).data)).not.toContain(ben.id);
    const convert = `/api/projects/${p1}/capacity/tasks`;
    const part = { id: winner, revision: 4, title: 'Review drawings', day: '2026-12-14', minutes: 120 };
    expect((await as(ana).post(convert, { ...part, opId: op() })).status).toBe(404);
    await appoint(cleo.id, 4);
    expect((await decide(ben, winner, 'release', 4)).status).toBe(404);
    expect((await decide(cleo, winner, 'release', 4)).status).toBe(200);
    await appoint(ben.id, 5);
    expect((await decide(ben, winner, 'release', 4)).status).toBe(409);
    expect((await decide(ben, loser, 'reserve', 3, slot)).status).toBe(200);
    expect((await decide(ana, loser, 'withdraw', 4)).status).toBe(200);
    expect((await balance()).planned).toBe(0);
    const allow = { ...slot, allowTasks: true };
    expect((await decide(ben, winner, 'reserve', 5, allow)).status).toBe(200);
    const payload = { ...part, revision: 6, opId: op() };
    expect((await as(ana).post(convert, { ...payload, opId: op(), minutes: 481 })).status).toBe(409);
    expect((await as(ben).post(convert, payload)).status).not.toBe(201);
    const setMonday = (minutes: number) => as(ben).put('/api/me/work-pattern',
      { opId: op(), minutes: [minutes, 240, 0, 0, 0, 0, 0] });
    expect((await setMonday(420)).status).toBe(200);
    expect((await as(ana).post(convert, { ...payload, opId: op() })).status).toBe(409);
    expect((await balance()).reserved).toBe(720);
    expect((await setMonday(480)).status).toBe(200);
    const attempts = [payload, { ...payload, opId: op() }];
    const created = await Promise.all(attempts.map(input => as(ana).post(convert, input)));
    expect(created.map(r => r.status).sort()).toEqual([201, 409]);
    const success = created.findIndex(r => r.status === 201);
    const replay = await as(ana).post(convert, attempts[success]!);
    expect(replay.data.taskId).toBe(created[success]!.data.taskId);
    expect((await as(ana).get(`/api/tasks/${replay.data.taskId}/effort`)).data.minutes).toBe(120);
    expect(await balance()).toMatchObject({ reserved: 600, planned: 720 });
    expect((await decide(ben, winner, 'release', 7)).status).toBe(200);
    expect((await balance()).planned).toBe(120);
    expect((await decide(ben, winner, 'reserve', 8, allow)).status).toBe(200);
    expect(await balance()).toMatchObject({ reserved: 600, planned: 720 });
    expect((await as(ana).post(convert, { ...part, revision: 9, opId: op(), minutes: 360 })).status).toBe(201);
    expect((await as(ana).post(convert, { ...part, revision: 10, opId: op(), day: '2026-12-15', minutes: 240 })).status).toBe(201);
    expect((await balance()).planned).toBe(720);
    expect((await as(ana).get(path + '/drafts')).data.drafts).toContainEqual(expect.objectContaining({
      id: winner, state: 'allocated', converted: 720,
    }));
    expect((await as(ben).get(list)).data.items).toEqual([]);
    const declined = await create();
    await send(declined);
    const retry = { opId: op() };
    for (let i = 0; i < 2; i++) expect((await decide(ben, declined, 'decline', 1, retry)).status).toBe(200);
    expect((await as(ben).get(list)).data.items).toEqual([]);
    const second = await create();
    await send(second);
    const results = await Promise.all(['approve', 'decline'].map(action => decide(ben, second, action, 1)));
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    await as(admin).del(`/api/workspaces/${ws}/capacity-viewers/${ana.id}`, { opId: op() });
    expect((await as(ben).get(list)).data.items).toEqual([]);
  });

  it('limits deputy access by membership and time and escalates overdue requests without project data', async () => {
    const { sql } = await import('../src/platform/db/index.js');
    const base = `/api/workspaces/${ws}`;
    const id = randomUUID();
    const at = (hours: number) => new Date(Date.now() + hours * 3600000).toISOString();
    const active = { userId: ben.id, from: at(-1), until: at(1) };
    const save = (expectedVersion: number, deputy: typeof active | null, memberIds = [ben.id, cleo.id]) =>
      as(admin).put(base + '/teams', { opId: op(), expectedVersion, id, name: 'Coverage', leadId: cleo.id, memberIds, projectIds: [], deputy });
    expect((await save(0, { ...active, userId: cleo.id })).status).toBe(400);
    expect((await save(0, { ...active, from: at(2) })).status).toBe(400);
    expect((await save(0, active, [cleo.id])).status).toBe(400);
    expect((await save(0, { ...active, from: at(1), until: at(2) })).status).toBe(200);
    const query = '&led=' + id;
    expect((await week(ben, query)).status).toBe(404);
    expect((await save(1, active)).status).toBe(200);
    expect((await week(ben, query)).data.ledTeams).toContainEqual({ id, name: 'Coverage', until: active.until });
    await as(admin).put(base + '/capacity-viewers/' + ana.id, { opId: op() });
    const path = base + '/capacity/requests';
    const draftId = (await as(ana).post(base + '/capacity/drafts', {
      opId: op(), projectId: p1, role: 'Coverage test', week: from, minutes: 60,
    })).data.id;
    expect((await as(ana).post(path, { opId: op(), id: draftId, teamId: id, revision: 0, action: 'send' })).status).toBe(200);
    expect((await week(admin)).data.escalations).toBeUndefined();
    await sql`update capacity_draft set changed_at = now() - interval '49 hours' where id = ${draftId}`;
    expect((await week(admin)).data.escalations).toEqual([{ teamId: id, name: 'Coverage', count: 1 }]);
    expect((await week(ana)).data.escalations).toBeUndefined();
    const decide = () => as(ben).post(path, { opId: op(), id: draftId, revision: 1, action: 'approve' });
    expect((await as(ben).get(path + '/' + id)).status).toBe(200);
    await sql`update team set deputy = jsonb_set(deputy, '{until}', to_jsonb(now() - interval '1 minute')) where id = ${id}`;
    expect((await week(ben, query)).status).toBe(404);
    expect((await as(ben).get(path + '/' + id)).status).toBe(404);
    expect((await decide()).status).toBe(404);
    expect((await save(2, active)).status).toBe(200);
    expect((await decide()).status).toBe(200);
    expect((await week(admin)).data.escalations).toBeUndefined();
    expect((await save(3, null)).status).toBe(200);
    expect((await week(ben, query)).status).toBe(404);
    expect((await week(cleo, query)).status).toBe(200);
  });

  it('counts all 20,001 efforts on a single day', async () => {
    const { sql } = await import('../src/platform/db/index.js');
    const template = await mk('Load fixture', {});
    await sql`with inserted as (
      insert into task (workspace_id, project_id, list_id, title, status_id, position, due_date)
      select workspace_id, project_id, list_id, 'Load ' || n, status_id, 'a' || n, '2027-01-11'
      from task cross join generate_series(1, 20001) n where id = ${template}
      returning id, workspace_id, project_id
    ), assigned as (
      insert into task_assignee (project_id, task_id, user_id)
      select project_id, id, ${ben.id} from inserted
    ) insert into task_effort (task_id, workspace_id, project_id, minutes)
      select id, workspace_id, project_id, 1 from inserted`;
    const result = await as(ben).get(`/api/workspaces/${ws}/capacity?from=2027-01-11&to=2027-01-11`);
    expect(result.data.people.find((p: { userId: string }) => p.userId === ben.id).planned).toBe(20001);
  }, 30000);

  it('Services counting per local day', () => {
    const r = shiftPerDay(new Date('2026-12-07T21:00:00Z'), new Date('2026-12-08T01:00:00Z'), 'Europe/Berlin');
    expect(r).toEqual({ '2026-12-07': 120, '2026-12-08': 120 });
  });
});
