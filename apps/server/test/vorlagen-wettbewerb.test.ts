import { beforeAll, expect, it } from 'vitest';
import { addDays, todayIn } from '@werft/domain';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Ev = { title: string; startDay: string | null; endDay: string | null; startTime: string | null; allDay: boolean };
type Task = { title: string; dueDate: string | null; assigneeIds: string[] };

/**
 * ADR 0233: T61 “Multi-day competition with jury and ceremony” – three days relative to the first day of the
 * competition, preparations on dates, placements only in the team area “Jury and prizes”.
 */
dbDescribe('Template T61: multi-day competition', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  const as = (u: User) => client(app, u.cookie);
  const today = todayIn('Europe/Berlin');
  const tag1 = addDays(today, 400);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
  });

  it('three days, building blocks, confidential jury, delay deadline', async () => {
    const anchors = { wettbewerb: tag1, juryvorbesprechung: addDays(tag1, -22), regionalrunde: addDays(tag1, -35) };
    const modules = ['logistik-baustein', 'programm-baustein', 'helfende-baustein', 'kommunikation-baustein', 'gaeste-baustein'];
    const plan = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T61/plan`, { anchors, modules, roles: { helfende: ben.id } })).data;
    expect(plan.counts.forms).toBe(3);
    expect(plan.counts.rules).toBe(3);
    expect(plan.past).toEqual([]);
    expect(plan.dated.find((d: { title: string }) => d.title === 'Wettbewerb durchführen')).toMatchObject({ date: tag1, milestone: true });

    const r = await as(ana).post(`/api/workspaces/${ws}/blueprints/T61/install`, { opId: op(), name: 'Landeswettbewerb', anchors, roles: { helfende: ben.id }, modules });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const pid = r.data.id as string;
    expect(r.data.home).toBe('overview');

    // Program of the three days with time
    const events = (await as(ana).get(`/api/projects/${pid}/events`)).data.items as Ev[];
    const ev = (t: string) => events.find((e) => e.title === t)!;
    expect(ev('Wettbewerb (drei Tage)')).toMatchObject({ allDay: true, startDay: tag1, endDay: addDays(tag1, 2) });
    expect(ev('Kennenlernabend')).toMatchObject({ startDay: tag1, startTime: '20:00' });
    expect(ev('Jurysitzung und Preisvergabe')).toMatchObject({ startDay: addDays(tag1, 1), startTime: '17:00' });
    expect(ev('Feierstunde mit Preisverleihung')).toMatchObject({ startDay: addDays(tag1, 2), startTime: '14:00' });
    expect(ev('Check-in Unterkunft und Abendessen')).toMatchObject({ startDay: tag1 }); // Building block accommodation

    // Time limits relative to deadlines; Role → responsible
    const tasks = (await as(ana).get(`/api/projects/${pid}/tasks?state=open`)).data.items as Task[];
    const task = (t: string) => tasks.find((x) => x.title === t)!;
    expect(task('Siegerliste erstellen und Urkunden drucken').dueDate).toBe(addDays(tag1, 1));
    expect(task('Standplan nach Fachgebieten erstellen').dueDate).toBe(addDays(tag1, -21));
    expect(task('Teilnehmende erstmals benachrichtigen').dueDate).toBe(addDays(tag1, -32));
    expect(task('Einsatzplan je Tag und Bereich erstellen').assigneeIds).toEqual([ben.id]);
    // Cancellation periods without contract date remain without maturity
    expect(task('Kostenlose Stornofrist der Räume prüfen').dueDate).toBeNull();

    // Ben (member about the role) does not see jury and prizes as well as leadership internally
    const benTitles = ((await as(ben).get(`/api/projects/${pid}/tasks?state=open`)).data.items as Task[]).map((t) => t.title);
    expect(benTitles).toContain('Helfende gewinnen');
    expect(benTitles).not.toContain('Siegerliste erstellen und Urkunden drucken');
    expect(benTitles).not.toContain('Budget aufstellen und Unterstützer klären');

    // Forms as a draft, rules paused
    expect(((await as(ana).get(`/api/projects/${pid}/forms`)).data.items as { state: string }[]).map((f) => f.state)).toEqual(['draft', 'draft', 'draft']);
    expect(((await as(ana).get(`/api/projects/${pid}/automations`)).data.items as { state: string }[]).every((x) => x.state === 'paused')).toBe(true);

    // Postpone the first competition day by one week: Days 2 and 3 hiking with
    const pl = (await as(ana).get(`/api/projects/${pid}/plan`)).data;
    const later = addDays(tag1, 7);
    expect((await as(ana).put(`/api/projects/${pid}/anchors/wettbewerb`, { opId: op(), expectedVersion: pl.version, date: later })).status).toBe(200);
    const moved = (await as(ana).get(`/api/projects/${pid}/events`)).data.items as Ev[];
    expect(moved.find((e) => e.title === 'Feierstunde mit Preisverleihung')).toMatchObject({ startDay: addDays(later, 2), startTime: '14:00' });
    expect(moved.find((e) => e.title === 'Juryvorbesprechung')).toMatchObject({ startDay: addDays(tag1, -22) });
  });
});
