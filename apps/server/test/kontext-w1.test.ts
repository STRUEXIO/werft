import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Item = { kind: string; title: string; relation: string | null; fixed?: boolean; day?: string | null };

/**
 * ADR 0167 (briefing “Contexts” W1): Context on content – dependencies and deadlines appear in the same
 * reference list as origin and material, only read (non-releasable), only visible; a mere linking does not
 * change the deadline or status.
 */
dbDescribe('W1: Context in Content', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let pid: string;
  const T: Record<string, { id: string; version: number; dueDate: string | null; completedAt: string | null }> = {};
  let ev: string;
  const as = (u: User) => client(app, u.cookie);
  const items = async (u: User, kind: string, id: string) => (await as(u).get(`/api/projects/${pid}/links?kind=${kind}&id=${id}`)).data.items as Item[];
  const brief = (xs: Item[]) => xs.map((x) => `${x.kind}:${x.title}:${x.relation ?? '-'}`).sort();

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Fachtag' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'docs'] } });
    // Team area without Ben with a confidential preliminary work
    const area = randomUUID();
    await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), id: area, name: 'Leitung' });
    const a = (await as(ana).get(`/api/projects/${pid}/areas`)).data.items[0];
    await as(ana).patch(`/api/areas/${area}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    const secretList = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), id: randomUUID(), name: 'Vertraulich', areaId: area })).data.id;
    for (const n of ['Programm', 'Raum buchen', 'Einladung']) T[n] = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: n, dueDate: '2027-03-01' })).data;
    T['Honorar klären'] = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Honorar klären', listId: secretList })).data;
    // Program waiting to book space and clarify fee; invitation waiting to program
    await as(ana).patch(`/api/tasks/${T['Programm']!.id}/dependencies`, { opId: op(), add: [T['Raum buchen']!.id, T['Honorar klären']!.id], remove: [] });
    await as(ana).patch(`/api/tasks/${T['Einladung']!.id}/dependencies`, { opId: op(), add: [T['Programm']!.id], remove: [] });
    ev = (await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Fachtag', when: { allDay: true, startDay: '2027-03-15' } })).data.id;
    const prog = (await as(ana).get(`/api/tasks/${T['Programm']!.id}`)).data;
    expect((await as(ana).put(`/api/tasks/${prog.id}/binding`, { opId: op(), expectedVersion: prog.version, eventId: ev, offset: -14 })).status).toBe(200);
  });

  it('Task: waits for / is needed for / deadline attached – not solvable, with date of event', async () => {
    const xs = await items(ana, 'task', T['Programm']!.id);
    expect(brief(xs)).toEqual(['event:Fachtag:boundTo', 'task:Einladung:neededBy', 'task:Honorar klären:needs', 'task:Raum buchen:needs']);
    expect(xs.every((x) => x.fixed)).toBe(true);
    expect(xs.find((x) => x.kind === 'event')?.day).toBe('2027-03-15');
  });

  it('Date: bound deadlines; hidden preparatory work neither as title nor as line', async () => {
    expect(brief(await items(ana, 'event', ev))).toEqual(['task:Programm:bound']);
    const benSees = await items(ben, 'task', T['Programm']!.id);
    expect(brief(benSees)).toEqual(['event:Fachtag:boundTo', 'task:Einladung:neededBy', 'task:Raum buchen:needs']);
    expect(JSON.stringify(benSees)).not.toContain('Honorar');
  });

  it('pure linking does not change deadline or status; solving does not erase anything', async () => {
    const before = (await as(ana).get(`/api/tasks/${T['Raum buchen']!.id}`)).data;
    const link = (on: boolean) => as(ana).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'task', id: before.id }, to: { kind: 'event', id: ev }, on });
    expect((await link(true)).status).toBe(200);
    const linked = (await as(ana).get(`/api/tasks/${before.id}`)).data;
    expect([linked.dueDate, linked.completedAt, linked.statusId, linked.version]).toEqual([before.dueDate, before.completedAt, before.statusId, before.version]);
    expect(brief(await items(ana, 'task', before.id))).toContain('event:Fachtag:-');
    expect((await link(false)).status).toBe(200);
    expect((await as(ana).get(`/api/tasks/${before.id}`)).status).toBe(200);
    expect((await as(ana).get(`/api/events/${ev}`)).status).toBe(200);
  });

  it('Preparatory work completed shows its condition', async () => {
    const r = (await as(ana).get(`/api/tasks/${T['Raum buchen']!.id}`)).data;
    await as(ana).patch(`/api/tasks/${r.id}`, { opId: op(), expectedVersion: r.version, patch: { completed: true } });
    const x = (await items(ana, 'task', T['Programm']!.id)).find((y) => y.title === 'Raum buchen') as Item & { done: boolean };
    expect(x.done).toBe(true);
  });
});
