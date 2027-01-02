import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { fold, toIcs } from '../src/modules/calendar/ics.js';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

// The calendar feed looks back 60 days from today. Read it as of the fixture dates (October 2026) so the
// assertions do not expire as real time moves on.
async function asOfFixtures<T>(fn: () => T | Promise<T>): Promise<T> {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-10-27T10:00:00Z') });
  try {
    return await fn();
  } finally {
    vi.useRealTimers();
  }
}

describe('iCalendar', () => {
  it('Masks text, folds long lines (UTF-8 whole), full day with the following day as the end', () => {
    const ics = toIcs('Camp, Sommer', [{ uid: 'a@werft', day: '2026-12-31', summary: 'Zelte; Plane, Seil\nneu', stamp: new Date('2026-10-27T10:00:00Z') }]);
    expect(ics).toContain('X-WR-CALNAME:Camp\\, Sommer\r\n');
    expect(ics).toContain('DTSTART;VALUE=DATE:20261231\r\nDTEND;VALUE=DATE:20270101');
    expect(ics).toContain('SUMMARY:Zelte\\; Plane\\, Seil\\nneu');
    expect(ics).toContain('DTSTAMP:20261027T100000Z');
    const long = fold(`SUMMARY:${'Ä'.repeat(60)}`);
    for (const line of long.split('\r\n')) expect(Buffer.byteLength(line)).toBeLessThanOrEqual(75);
    expect(long.split('\r\n').map((l, i) => (i ? l.slice(1) : l)).join('')).toBe(`SUMMARY:${'Ä'.repeat(60)}`);
  });
});

/**
 * Package P16 “Views”: Table (server sorted and filtered, page by page), calendar (time period), calendar
 * subscription (ICS via secret address) – all in the access area (team areas, guests).
 */
dbDescribe('Views: Table, Calendar, Subscription', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let cara: User;
  let pid: string;
  let listA: string;
  let listB: string;
  let hidden: string;
  let statuses: { id: string; category: string }[];
  let label: string;
  const as = (u: User) => client(app, u.cookie);
  const T = (u: User, qs: string) => as(u).get(`/api/projects/${pid}/table?today=2026-10-27&${qs}`);
  const titles = (r: { data: { items: { title: string }[] } }) => r.data.items.map((x) => x.title);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cara = await inviteNewUser(app, admin, ws, 'cara@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommercamp' })).data.id;
    for (const u of [ben, cara]) await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: u.id });
    const snap = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;
    listA = snap.lists[0].id;
    statuses = snap.statuses;
    listB = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Verpflegung' })).data.id;
    label = (await as(ana).post(`/api/projects/${pid}/labels`, { opId: op(), name: 'Wichtig', color: 'red' })).data.id;
    const mk = async (title: string, extra: Record<string, unknown> = {}, listId = listA) => (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title, listId, ...extra })).data;
    const zelte = await mk('Zelte, Planen', { dueDate: '2026-10-20' }); // Overdue
    const busse = await mk('Busse buchen', { dueDate: '2026-10-27', assigneeIds: [ben.id] }); // Today
    await mk('Anmeldung prüfen', { dueDate: '2026-10-30' }); // This week
    await mk('Ausweise drucken', { dueDate: '2026-11-15' });
    const essen = await mk('Essen bestellen', {}, listB);
    await mk('Getränke', { dueDate: '2026-11-02' }, listB);
    await as(ana).patch(`/api/tasks/${zelte.id}`, { opId: op(), expectedVersion: zelte.version, patch: { priority: 1 } });
    await as(ana).patch(`/api/tasks/${busse.id}`, { opId: op(), expectedVersion: busse.version, patch: { priority: 3 } });
    await as(ana).patch(`/api/tasks/${essen.id}/labels`, { opId: op(), add: [label], remove: [] });
    const done = await mk('Platz reservieren', { dueDate: '2026-10-25' });
    await as(ana).patch(`/api/tasks/${done.id}`, { opId: op(), expectedVersion: done.version, patch: { completed: true } });
    await mk('Unteraufgabe Busse', { parentId: busse.id, dueDate: '2026-10-28' });
    // Team area with own list (cara not in the team)
    const personal = randomUUID();
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: personal, name: 'Personal' });
    await as(ana).put(`/api/areas/${personal}/members/${ben.id}`, { opId: op(), role: 'member' });
    hidden = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Verträge', areaId: personal })).data.id;
    await mk('Gehaltsliste', { dueDate: '2026-10-28' }, hidden);
    const a = (await as(ana).get(`/api/projects/${pid}/areas`)).data.items[0];
    await as(ana).patch(`/api/areas/${personal}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
  });

  it('breaks title and date ties by ascending task number across page boundaries', async () => {
    const api = as(ana);
    const project = await api.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Table ties' });
    const path = `/api/projects/${project.data.id}`;
    const numbers: number[] = [];
    for (const dueDate of [null, '2027-01-03', null, '2027-01-03', '2027-01-04']) {
      const result = await api.post(path + '/tasks', { opId: op(), title: 'Same title', ...(dueDate ? { dueDate } : {}) });
      expect(result.status).toBe(201);
      numbers.push(result.data.number);
    }
    const read = async (sort: string) => {
      const pages = await Promise.all([0, 2, 4].map(offset =>
        api.get(path + `/table?sort=${sort}&limit=2&offset=${offset}`)));
      return pages.flatMap(page => page.data.items.map((row: { number: number }) => row.number));
    };
    expect(await read('title&dir=desc')).toEqual(numbers);
    expect(await read('due&dir=asc')).toEqual([numbers[1], numbers[3], numbers[4], numbers[0], numbers[2]]);
    expect(await read('due&dir=desc')).toEqual([numbers[4], numbers[1], numbers[3], numbers[0], numbers[2]]);
  });

  it('Table: Order as the list, sort by column (empty dates last), pages with total number', async () => {
    expect(titles(await T(ana, ''))).toEqual(['Zelte, Planen', 'Busse buchen', 'Anmeldung prüfen', 'Ausweise drucken', 'Essen bestellen', 'Getränke', 'Gehaltsliste']);
    expect(titles(await T(ana, 'sort=due'))).toEqual(['Zelte, Planen', 'Busse buchen', 'Gehaltsliste', 'Anmeldung prüfen', 'Getränke', 'Ausweise drucken', 'Essen bestellen']);
    expect(titles(await T(ana, 'sort=due&dir=desc'))[0]).toBe('Ausweise drucken');
    expect(titles(await T(ana, 'sort=due&dir=desc')).at(-1)).toBe('Essen bestellen');
    expect(titles(await T(ana, 'sort=priority')).slice(0, 2)).toEqual(['Zelte, Planen', 'Busse buchen']);
    expect(titles(await T(ana, 'sort=title')).slice(0, 2)).toEqual(['Anmeldung prüfen', 'Ausweise drucken']);
    expect(titles(await T(ana, 'sort=list&dir=desc'))[0]).toBe('Gehaltsliste');
    const p1 = await T(ana, 'sort=title&limit=3');
    const p2 = await T(ana, 'sort=title&limit=3&offset=3');
    expect(p1.data.total).toBe(7);
    expect([...titles(p1), ...titles(p2)]).toHaveLength(6);
    expect(new Set([...titles(p1), ...titles(p2)]).size).toBe(6);
    expect(titles(await T(ana, 'state=done'))).toEqual(['Platz reservieren']);
    expect((await T(ana, 'state=all')).data.total).toBe(8);
    expect((await T(ana, 'sort=quatsch')).status).toBe(400);
  });

  it('Table: Filters by text, status, list, label, responsible, priority, event', async () => {
    expect(titles(await T(ana, 'q=bu'))).toEqual(['Busse buchen']);
    expect(titles(await T(ana, 'q=%25'))).toEqual([]);
    expect(titles(await T(ana, `lists=${listB}`))).toEqual(['Essen bestellen', 'Getränke']);
    expect(titles(await T(ana, `label=${label}`))).toEqual(['Essen bestellen']);
    expect(titles(await T(ana, `assignee=${ben.id}`))).toEqual(['Busse buchen']);
    expect((await T(ana, 'assignee=none')).data.total).toBe(6);
    expect(titles(await T(ana, 'priority=1'))).toEqual(['Zelte, Planen']);
    expect((await T(ana, 'priority=none')).data.total).toBe(5);
    expect(titles(await T(ana, 'due=overdue'))).toEqual(['Zelte, Planen']);
    expect(titles(await T(ana, 'due=today'))).toEqual(['Busse buchen']);
    expect(titles(await T(ana, 'due=week&sort=due'))).toEqual(['Busse buchen', 'Gehaltsliste', 'Anmeldung prüfen', 'Getränke']);
    expect(titles(await T(ana, 'due=none'))).toEqual(['Essen bestellen']);
    // Audit F05: “Not yet scheduled” = neither start nor date (only start counts as scheduled)
    expect(titles(await T(ana, 'unplanned=1'))).toEqual(['Essen bestellen']);
    const essen = (await T(ana, 'unplanned=1')).data.items[0];
    await as(ana).patch(`/api/tasks/${essen.id}`, { opId: op(), expectedVersion: essen.version, patch: { startDate: '2026-11-01' } });
    expect(titles(await T(ana, 'due=none'))).toEqual(['Essen bestellen']);
    expect((await T(ana, 'unplanned=1')).data.total).toBe(0);
    const fresh = (await T(ana, 'due=none')).data.items[0];
    await as(ana).patch(`/api/tasks/${essen.id}`, { opId: op(), expectedVersion: fresh.version, patch: { startDate: null } });
    const open = statuses.find((s) => s.category === 'open')!.id;
    expect((await T(ana, `status=${open}`)).data.total).toBe(7);
    expect((await T(ana, `status=${open},${statuses.find((s) => s.category === 'done')!.id}&state=all`)).data.total).toBe(8);
  });

  it('Calendar: period of subtasks and accomplishments; maximum two months', async () => {
    const r = await as(ana).get(`/api/projects/${pid}/calendar?from=2026-10-26&to=2026-11-01`);
    expect(r.data.items.map((x: { title: string }) => x.title)).toEqual(['Busse buchen', 'Gehaltsliste', 'Unteraufgabe Busse', 'Anmeldung prüfen']);
    const wide = await as(ana).get(`/api/projects/${pid}/calendar?from=2026-10-01&to=2026-11-30`);
    expect(wide.data.items.map((x: { title: string }) => x.title)).toContain('Platz reservieren');
    expect((await as(ana).get(`/api/projects/${pid}/calendar?from=2026-10-01&to=2027-01-30`)).status).toBe(400);
    expect((await as(ana).get(`/api/projects/${pid}/calendar?from=2026-11-01&to=2026-10-01`)).status).toBe(400);
    expect((await as(ana).get(`/api/projects/${pid}/calendar?from=2026-11-01&to=2026-11-31`)).status).toBe(400);
  });

  it('Access area: Table, total number and calendar do not show hidden', async () => {
    expect(titles(await T(cara, 'sort=due'))).not.toContain('Gehaltsliste');
    expect((await T(cara, '')).data.total).toBe(6);
    expect(titles(await T(cara, `lists=${hidden}`))).toEqual([]);
    const cal = await as(cara).get(`/api/projects/${pid}/calendar?from=2026-10-26&to=2026-11-01`);
    expect(cal.data.items.map((x: { title: string }) => x.title)).not.toContain('Gehaltsliste');
    expect(titles(await T(ben, `lists=${hidden}`))).toEqual(['Gehaltsliste']);
  });

  it('Calendar subscription: secret address, only visible, renew and terminate make the old invalid', async () => {
    expect((await as(cara).get(`/api/projects/${pid}/calendar-feed`)).data).toEqual({ active: false, createdAt: null });
    const opId = op();
    const r = await as(cara).post(`/api/projects/${pid}/calendar-feed`, { opId });
    expect(r.status).toBe(201);
    expect(r.data.url).toMatch(/\/api\/ics\/[A-Za-z0-9_-]{40,}\.ics$/);
    // Repeat: same effect, but the address is only in the first answer
    const again = await as(cara).post(`/api/projects/${pid}/calendar-feed`, { opId });
    expect(again.data.url).toBeUndefined();
    expect((await as(cara).get(`/api/projects/${pid}/calendar-feed`)).data.active).toBe(true);
    const path = new URL(r.data.url).pathname;
    const res = await asOfFixtures(() => app.request(path));
    expect(res.status).toBe(200);
    expect(res.headers.get('content-type')).toContain('text/calendar');
    const body = await res.text();
    expect(body.startsWith('BEGIN:VCALENDAR\r\n')).toBe(true);
    expect(body).toContain('X-WR-CALNAME:Sommercamp (Werft)');
    expect(body).toContain('SUMMARY:Zelte\\, Planen');
    expect(body).toContain('SUMMARY:✓ Platz reservieren');
    expect(body).toContain('DTSTART;VALUE=DATE:20261027');
    expect(body).not.toContain('Gehaltsliste'); // hidden area
    expect((body.match(/BEGIN:VEVENT/g) ?? []).length).toBe(7);
    // Ben has his own subscription – with the team area
    const benUrl = (await as(ben).post(`/api/projects/${pid}/calendar-feed`, { opId: op() })).data.url;
    expect(await (await asOfFixtures(() => app.request(new URL(benUrl).pathname))).text()).toContain('Gehaltsliste');
    // Renew: old address invalid
    const renewed = (await as(cara).post(`/api/projects/${pid}/calendar-feed`, { opId: op() })).data.url;
    expect((await app.request(path)).status).toBe(404);
    expect((await app.request(new URL(renewed).pathname)).status).toBe(200);
    // Stop
    await as(cara).del(`/api/projects/${pid}/calendar-feed`, { opId: op() });
    expect((await app.request(new URL(renewed).pathname)).status).toBe(404);
    expect((await app.request('/api/ics/kaputt.ics')).status).toBe(404);
    // Leaving Project: Abo Away
    const benPath = new URL(benUrl).pathname;
    await as(ben).del(`/api/projects/${pid}/members/${ben.id}`, { opId: op() });
    expect((await app.request(benPath)).status).toBe(404);
  });

  it('Guests: Table, calendar and subscription only in release', async () => {
    const technik = randomUUID();
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: technik, name: 'Technik' });
    await as(ana).put(`/api/lists/${listB}/area`, { opId: op(), areaId: technik });
    const inv = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gast@extern.test', access: 'view', wholeProject: false, areaIds: [technik] })).data;
    const acc = await client(app).post(`/api/invitations/${inv.acceptUrl.split('/').pop()}/accept`, { name: 'Gast', password: 'geheim-1234' });
    const gast = { cookie: cookieFrom(acc.res), id: '' };
    expect(titles(await T(gast, ''))).toEqual(['Essen bestellen', 'Getränke']);
    expect((await T(gast, '')).data.total).toBe(2);
    const cal = await as(gast).get(`/api/projects/${pid}/calendar?from=2026-10-01&to=2026-11-30`);
    expect(cal.data.items.map((x: { title: string }) => x.title)).toEqual(['Getränke']);
    const feed = await as(gast).post(`/api/projects/${pid}/calendar-feed`, { opId: op() });
    expect(feed.status).toBe(201);
    const body = await (await asOfFixtures(() => app.request(new URL(feed.data.url).pathname))).text();
    expect((body.match(/BEGIN:VEVENT/g) ?? []).length).toBe(1);
    expect(body).toContain('SUMMARY:Getränke');
  });
});
