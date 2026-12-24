import { randomUUID } from 'node:crypto';
import { holidayCheck, fromAnchor } from '@werft/domain';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; title: string; dueDate: string | null; version: number; binding?: { eventId: string; offset: number; unit: string } | null };

/**
 * ADR 0114 (check 0.111 F04): “Preparation n days before the event” is a rule, not a one-time date. Move event
 * → Move tied tasks (preview shows them), stay fixed, stay completed; date changed by hand releases the
 * binding; binding can be set and released; copies tied to the copied events.
 */
dbDescribe('Dates and tasks: Retention instead of double care', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let pid: string;
  let ev: string;
  const as = (u: User) => client(app, u.cookie);
  const task = async (id: string) => (await as(ana).get(`/api/tasks/${id}`)).data as Task;
  const when = (day: string) => ({ allDay: true, startDay: day });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Workshop' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events'] } });
    ev = randomUUID();
    await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: ev, title: 'Workshop', when: when('2026-11-20') });
  });

  it('Report: Workshop 20.11., preparation 3 days before; postponement to 27.11. → task on 24.11.', async () => {
    const bound = (await as(ana).post(`/api/events/${ev}/tasks`, { opId: op(), title: 'Material packen', daysBefore: 3 })).data as Task;
    expect(bound).toMatchObject({ dueDate: '2026-11-17', binding: { eventId: ev, offset: -3, unit: 'days' } });
    const fixed = (await as(ana).post(`/api/events/${ev}/tasks`, { opId: op(), title: 'Anmeldeschluss Kammer', daysBefore: 10, bind: false })).data as Task;
    expect(fixed).toMatchObject({ dueDate: '2026-11-10', binding: null });
    const work = (await as(ana).post(`/api/events/${ev}/tasks`, { opId: op(), title: 'Unterlagen drucken', daysBefore: 2, unit: 'workdays' })).data as Task;
    expect(work.dueDate).toBe('2026-11-18');
    const done = (await as(ana).post(`/api/events/${ev}/tasks`, { opId: op(), title: 'Raum anfragen', daysBefore: 14 })).data as Task;
    await as(ana).patch(`/api/tasks/${done.id}`, { opId: op(), expectedVersion: done.version, patch: { completed: true } });

    // Preview lists the bound open tasks – nothing changes
    const pv = (await as(ana).post(`/api/events/${ev}/move-preview`, { when: when('2026-11-27') })).data;
    expect(pv.tasks.map((x: { title: string; from: string; to: string }) => `${x.title}:${x.from}→${x.to}`).sort()).toEqual(['Material packen:2026-11-17→2026-11-24', 'Unterlagen drucken:2026-11-18→2026-11-25']);
    expect((await task(bound.id)).dueDate).toBe('2026-11-17');

    const e = (await as(ana).get(`/api/events/${ev}`)).data;
    expect((await as(ana).patch(`/api/events/${ev}`, { opId: op(), expectedVersion: e.version, patch: { when: when('2026-11-27') } })).status).toBe(200);
    expect((await task(bound.id)).dueDate).toBe('2026-11-24');
    expect((await task(work.id)).dueDate).toBe(fromAnchor('2026-11-27', -2, 'workdays', holidayCheck('DE-BW')));
    expect((await task(fixed.id)).dueDate).toBe('2026-11-10'); // Fixed external deadline remains
    expect((await task(done.id)).dueDate).toBe('2026-11-06'); // Remains in the
  });

  it('Change date by hand releases the bond (no later overwrite); reset bond with current distance', async () => {
    const t = (await as(ana).post(`/api/events/${ev}/tasks`, { opId: op(), title: 'Catering bestätigen', daysBefore: 5 })).data as Task;
    expect(t.dueDate).toBe('2026-11-22');
    const r = await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { dueDate: '2026-11-19' } });
    expect(r.data.binding).toBeNull();
    let e = (await as(ana).get(`/api/events/${ev}`)).data;
    await as(ana).patch(`/api/events/${ev}`, { opId: op(), expectedVersion: e.version, patch: { when: when('2026-12-04') } });
    expect((await task(t.id)).dueDate).toBe('2026-11-19');
    // tied again: current distance (19.11. to 04.12. = −15 days)
    const cur = await task(t.id);
    const b = await as(ana).put(`/api/tasks/${t.id}/binding`, { opId: op(), expectedVersion: cur.version, eventId: ev });
    expect(b.status).toBe(200);
    expect(b.data.binding).toMatchObject({ eventId: ev, offset: -15 });
    // Explicit distance
    const b2 = await as(ana).put(`/api/tasks/${t.id}/binding`, { opId: op(), expectedVersion: b.data.version, eventId: ev, offset: -1, unit: 'days' });
    expect(b2.data.dueDate).toBe('2026-12-03');
    // Solve: date remains
    const b3 = await as(ana).put(`/api/tasks/${t.id}/binding`, { opId: op(), expectedVersion: b2.data.version, eventId: null });
    expect(b3.data).toMatchObject({ binding: null, dueDate: '2026-12-03' });
    e = (await as(ana).get(`/api/events/${ev}`)).data;
    await as(ana).patch(`/api/events/${ev}`, { opId: op(), expectedVersion: e.version, patch: { when: when('2026-12-11') } });
    expect((await task(t.id)).dueDate).toBe('2026-12-03');
    // Outdated version: conflict instead of silent overwriting
    expect((await as(ana).put(`/api/tasks/${t.id}/binding`, { opId: op(), expectedVersion: b2.data.version, eventId: ev })).status).toBe(409);
  });

  it('Duplicate project: binding points to the copied date', async () => {
    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Workshop 2', include: {} })).data.id as string;
    const tasks = (await as(ana).get(`/api/projects/${copy}/tasks?state=open`)).data.items as Task[];
    const events = (await as(ana).get(`/api/projects/${copy}/events`)).data.items as { id: string }[];
    const packen = tasks.find((x) => x.title === 'Material packen')!;
    expect(packen.binding?.eventId).toBe(events[0]!.id);
    expect(tasks.find((x) => x.title === 'Anmeldeschluss Kammer')!.binding ?? null).toBeNull();
  });
});
