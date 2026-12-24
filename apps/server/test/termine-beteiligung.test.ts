import { randomUUID } from 'node:crypto';
import { addDays, todayIn } from '@werft/domain';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0101: Beteiligung (Projektmitglieder mit Funktion und eigener Antwort, keine Gäste, keine Mitgliedschaft durch
 * Teilnahme) und „durchgeführt“ (nur begonnene, nicht abgesagte Termine; zurücknehmbar).
 */
dbDescribe('Termine: Beteiligung und durchgeführt', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User; // Leitung
  let ben: User; // Mitglied
  let cem: User; // Arbeitsgruppe, nicht im Projekt
  let gina: User; // Gast
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const today = todayIn('Europe/Berlin');
  const create = (body: object) => as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), ...body });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cem = await inviteNewUser(app, admin, ws, 'cem@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const g = (await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'gina@kunde.test', access: 'view', wholeProject: true, areaIds: [] })).data;
    const acc = await client(app).post(`/api/invitations/${g.acceptUrl.split('/').pop()}/accept`, { name: 'Gina', password: 'geheim-1234' });
    gina = { cookie: cookieFrom(acc.res), id: '' };
    gina.id = (await as(gina).get('/api/me')).data.user.id;
  });

  it('Beteiligte: nur Mitglieder (keine Gäste, keine Fremden); Einladung als Hinweis; Funktion getrennt von der Antwort', async () => {
    const e = (await create({ title: 'Standbesprechung', when: { allDay: false, startDay: addDays(today, 7), startTime: '10:00', endTime: '11:00' } })).data;
    const set = (body: object) => as(ana).put(`/api/events/${e.id}/attendees`, { opId: op(), ...body });
    expect((await set({ set: [{ userId: gina.id }] })).status).toBe(422);
    expect((await set({ set: [{ userId: cem.id }] })).status).toBe(422);
    const r = await set({ set: [{ userId: ben.id, role: 'Protokoll' }, { userId: ana.id, role: 'Moderation' }] });
    expect(r.status).toBe(200);
    expect(r.data.attendees).toEqual([
      expect.objectContaining({ userId: ben.id, role: 'Protokoll', response: 'open' }),
      expect.objectContaining({ userId: ana.id, role: 'Moderation', response: 'open' }),
    ]);
    // Cem wurde nicht Mitglied
    expect((await as(cem).get(`/api/events/${e.id}`)).status).toBe(404);
    const inbox = (await as(ben).get('/api/notifications')).data.items as { kind: string; eventId: string; title: string }[];
    expect(inbox.find((n) => n.kind === 'event')).toMatchObject({ eventId: e.id, title: 'Standbesprechung' });
    // Funktion ändern lädt nicht erneut ein
    await set({ set: [{ userId: ben.id, role: 'Technik' }] });
    expect(((await as(ben).get('/api/notifications')).data.items as { kind: string }[]).filter((n) => n.kind === 'event')).toHaveLength(1);

    // Antworten: nur selbst, nur wer beteiligt ist; Absage informiert die einladende Person
    expect((await as(cem).post(`/api/events/${e.id}/response`, { opId: op(), response: 'yes' })).status).toBe(404);
    expect((await as(gina).post(`/api/events/${e.id}/response`, { opId: op(), response: 'yes' })).status).toBe(422);
    expect((await as(ben).post(`/api/events/${e.id}/response`, { opId: op(), response: 'yes' })).data.attendees.find((a: { userId: string }) => a.userId === ben.id)).toMatchObject({ response: 'yes', role: 'Technik' });
    await as(ben).post(`/api/events/${e.id}/response`, { opId: op(), response: 'no' });
    expect(((await as(ana).get('/api/notifications')).data.items as { title: string }[]).some((n) => n.title === 'Absage: Standbesprechung')).toBe(true);
    // Liste: Beteiligte mit Antwort auch in der Agenda
    const list = (await as(ben).get(`/api/projects/${pid}/events`)).data.items as { id: string; attendees: { userId: string; response: string }[] }[];
    expect(list.find((x) => x.id === e.id)!.attendees.find((a) => a.userId === ben.id)!.response).toBe('no');
    // Entfernen
    expect((await set({ remove: [ben.id] })).data.attendees.map((a: { userId: string }) => a.userId)).toEqual([ana.id]);
    // Gäste dürfen Beteiligte nicht setzen
    expect((await as(gina).put(`/api/events/${e.id}/attendees`, { opId: op(), set: [] })).status).toBe(403);
  });

  it('durchgeführt: erst ab Beginn, nicht abgesagt; zurücknehmbar; keine Antwort mehr danach', async () => {
    const future = (await create({ title: 'Zukunft', when: { allDay: true, startDay: addDays(today, 3) } })).data;
    expect((await as(ana).post(`/api/events/${future.id}/complete`, { opId: op(), completed: true })).status).toBe(422);
    const past = (await create({ title: 'Workshop gestern', when: { allDay: true, startDay: addDays(today, -1) } })).data;
    await as(ana).put(`/api/events/${past.id}/attendees`, { opId: op(), set: [{ userId: ben.id }] });
    const done = await as(ana).post(`/api/events/${past.id}/complete`, { opId: op(), completed: true });
    expect(done.status).toBe(200);
    expect(done.data).toMatchObject({ state: 'completed', completedBy: ana.id });
    expect((await as(ben).post(`/api/events/${past.id}/response`, { opId: op(), response: 'yes' })).status).toBe(422);
    expect((await as(ana).post(`/api/events/${past.id}/cancel`, { opId: op(), cancelled: true })).status).toBe(422);
    const back = await as(ana).post(`/api/events/${past.id}/complete`, { opId: op(), completed: false });
    expect(back.data).toMatchObject({ state: 'scheduled', completedAt: null });
    const draft = (await create({ title: 'Ohne Datum' })).data;
    expect((await as(ana).post(`/api/events/${draft.id}/complete`, { opId: op(), completed: true })).status).toBe(422);
    expect((await as(gina).post(`/api/events/${past.id}/complete`, { opId: op(), completed: true })).status).toBe(403);
  });
});
