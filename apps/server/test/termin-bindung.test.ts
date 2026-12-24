import { randomUUID } from 'node:crypto';
import { holidayCheck, fromAnchor } from '@werft/domain';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Task = { id: string; title: string; dueDate: string | null; version: number; binding?: { eventId: string; offset: number; unit: string } | null };

/**
 * ADR 0114 (Nachprüfung 0.111 F04): „Vorbereitung n Tage vor dem Termin“ ist eine Regel, kein einmaliges Datum. Termin
 * verschieben → gebundene Aufgaben wandern mit (Vorschau zeigt sie), feste bleiben, erledigte bleiben; von Hand geändertes
 * Datum löst die Bindung; Bindung lässt sich setzen und lösen; Kopien binden an die kopierten Termine.
 */
dbDescribe('Termine und Aufgaben: Bindung statt Doppelpflege', () => {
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

  it('Bericht: Workshop 20.11., Vorbereitung 3 Tage vorher; Verschieben auf 27.11. → Aufgabe am 24.11.', async () => {
    const bound = (await as(ana).post(`/api/events/${ev}/tasks`, { opId: op(), title: 'Material packen', daysBefore: 3 })).data as Task;
    expect(bound).toMatchObject({ dueDate: '2026-11-17', binding: { eventId: ev, offset: -3, unit: 'days' } });
    const fixed = (await as(ana).post(`/api/events/${ev}/tasks`, { opId: op(), title: 'Anmeldeschluss Kammer', daysBefore: 10, bind: false })).data as Task;
    expect(fixed).toMatchObject({ dueDate: '2026-11-10', binding: null });
    const work = (await as(ana).post(`/api/events/${ev}/tasks`, { opId: op(), title: 'Unterlagen drucken', daysBefore: 2, unit: 'workdays' })).data as Task;
    expect(work.dueDate).toBe('2026-11-18');
    const done = (await as(ana).post(`/api/events/${ev}/tasks`, { opId: op(), title: 'Raum anfragen', daysBefore: 14 })).data as Task;
    await as(ana).patch(`/api/tasks/${done.id}`, { opId: op(), expectedVersion: done.version, patch: { completed: true } });

    // Vorschau nennt die gebundenen offenen Aufgaben – nichts ändert sich dabei
    const pv = (await as(ana).post(`/api/events/${ev}/move-preview`, { when: when('2026-11-27') })).data;
    expect(pv.tasks.map((x: { title: string; from: string; to: string }) => `${x.title}:${x.from}→${x.to}`).sort()).toEqual(['Material packen:2026-11-17→2026-11-24', 'Unterlagen drucken:2026-11-18→2026-11-25']);
    expect((await task(bound.id)).dueDate).toBe('2026-11-17');

    const e = (await as(ana).get(`/api/events/${ev}`)).data;
    expect((await as(ana).patch(`/api/events/${ev}`, { opId: op(), expectedVersion: e.version, patch: { when: when('2026-11-27') } })).status).toBe(200);
    expect((await task(bound.id)).dueDate).toBe('2026-11-24');
    expect((await task(work.id)).dueDate).toBe(fromAnchor('2026-11-27', -2, 'workdays', holidayCheck('DE-BW')));
    expect((await task(fixed.id)).dueDate).toBe('2026-11-10'); // feste externe Frist bleibt
    expect((await task(done.id)).dueDate).toBe('2026-11-06'); // erledigt bleibt
  });

  it('Datum von Hand ändern löst die Bindung (keine spätere Überschreibung); Bindung wieder setzen mit jetzigem Abstand', async () => {
    const t = (await as(ana).post(`/api/events/${ev}/tasks`, { opId: op(), title: 'Catering bestätigen', daysBefore: 5 })).data as Task;
    expect(t.dueDate).toBe('2026-11-22');
    const r = await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { dueDate: '2026-11-19' } });
    expect(r.data.binding).toBeNull();
    let e = (await as(ana).get(`/api/events/${ev}`)).data;
    await as(ana).patch(`/api/events/${ev}`, { opId: op(), expectedVersion: e.version, patch: { when: when('2026-12-04') } });
    expect((await task(t.id)).dueDate).toBe('2026-11-19');
    // wieder binden: jetziger Abstand (19.11. zu 04.12. = −15 Tage)
    const cur = await task(t.id);
    const b = await as(ana).put(`/api/tasks/${t.id}/binding`, { opId: op(), expectedVersion: cur.version, eventId: ev });
    expect(b.status).toBe(200);
    expect(b.data.binding).toMatchObject({ eventId: ev, offset: -15 });
    // ausdrücklicher Abstand
    const b2 = await as(ana).put(`/api/tasks/${t.id}/binding`, { opId: op(), expectedVersion: b.data.version, eventId: ev, offset: -1, unit: 'days' });
    expect(b2.data.dueDate).toBe('2026-12-03');
    // lösen: Datum bleibt
    const b3 = await as(ana).put(`/api/tasks/${t.id}/binding`, { opId: op(), expectedVersion: b2.data.version, eventId: null });
    expect(b3.data).toMatchObject({ binding: null, dueDate: '2026-12-03' });
    e = (await as(ana).get(`/api/events/${ev}`)).data;
    await as(ana).patch(`/api/events/${ev}`, { opId: op(), expectedVersion: e.version, patch: { when: when('2026-12-11') } });
    expect((await task(t.id)).dueDate).toBe('2026-12-03');
    // veraltete Version: Konflikt statt stiller Überschreibung
    expect((await as(ana).put(`/api/tasks/${t.id}/binding`, { opId: op(), expectedVersion: b2.data.version, eventId: ev })).status).toBe(409);
  });

  it('Projekt duplizieren: Bindung zeigt auf den kopierten Termin', async () => {
    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Workshop 2', include: {} })).data.id as string;
    const tasks = (await as(ana).get(`/api/projects/${copy}/tasks?state=open`)).data.items as Task[];
    const events = (await as(ana).get(`/api/projects/${copy}/events`)).data.items as { id: string }[];
    const packen = tasks.find((x) => x.title === 'Material packen')!;
    expect(packen.binding?.eventId).toBe(events[0]!.id);
    expect(tasks.find((x) => x.title === 'Anmeldeschluss Kammer')!.binding ?? null).toBeNull();
  });
});
