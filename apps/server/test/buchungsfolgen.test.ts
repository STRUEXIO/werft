import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Buchungsfolgen (G09 Stufe 2, ADR 0089): Termin verschieben zeigt vorab, was mit Buchungen und Einsätzen passiert;
 * „mitverschieben“ verschiebt alles gemeinsam (gleiche Dauer) – ein Ressourcenkonflikt bricht die ganze Änderung ab.
 * Zugesagte Einsätze brauchen eine neue Zusage. Ohne Wunsch bleibt alles, wo es ist.
 */
dbDescribe('Buchungsfolgen beim Verschieben eines Termins', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let gast: User;
  let pid: string;
  let raum: string;
  const as = (u: User) => client(app, u.cookie);
  const book = (when: object, extra: object = {}) => as(ana).post(`/api/projects/${pid}/bookings`, { opId: op(), id: randomUUID(), resourceId: raum, when, ...extra });
  const timed = (startDay: string, startTime: string, endTime: string) => ({ allDay: false, startDay, startTime, endTime });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'helfer@extern.test', access: 'view', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Hugo Helfer', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    gast.id = (await as(gast).get('/api/me')).data.user.id;
    raum = (await as(ana).post(`/api/projects/${pid}/resources`, { opId: op(), id: randomUUID(), name: 'Halle', kind: 'room' })).data.id;
  });

  it('Vorschau, ohne Wunsch bleibt alles, mitverschieben verschiebt gemeinsam; zugesagter Einsatz braucht neue Zusage', async () => {
    const ev = (await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Aufbau', when: timed('2027-03-08', '08:00', '12:00') })).data;
    const b = (await book({ startDay: '2027-03-08', startTime: '07:00', endTime: '13:00' }, { eventId: ev.id })).data;
    const s = (await as(ana).post(`/api/projects/${pid}/shifts`, { opId: op(), id: randomUUID(), title: 'Aufbauhilfe', userId: gast.id, eventId: ev.id, when: { startDay: '2027-03-08', startTime: '08:00', endTime: '10:00' } })).data;
    await as(gast).post(`/api/projects/${pid}/shifts/${s.id}/respond`, { opId: op(), expectedVersion: s.version, answer: 'confirmed' });
    const pv = await as(ana).post(`/api/events/${ev.id}/move-preview`, { when: timed('2027-03-09', '09:00', '13:00') });
    expect(pv.data.items).toEqual([
      expect.objectContaining({ kind: 'booking', title: 'Halle', from: '08.03.2027 07:00–13:00', to: '09.03.2027 08:00–14:00', conflict: null }),
      expect.objectContaining({ kind: 'shift', title: 'Aufbauhilfe', from: '08.03.2027 08:00–10:00', to: '09.03.2027 09:00–11:00' }),
    ]);
    // Vorschau ändert nichts
    let r = (await as(ana).get(`/api/projects/${pid}/resources?from=2027-03-01&to=2027-03-31`)).data;
    expect(r.bookings[0]).toMatchObject({ startDay: '2027-03-08', startTime: '07:00' });
    // ohne Wunsch: nur der Termin
    let e1 = (await as(ana).patch(`/api/events/${ev.id}`, { opId: op(), expectedVersion: ev.version, patch: { when: timed('2027-03-09', '09:00', '13:00') } })).data;
    r = (await as(ana).get(`/api/projects/${pid}/resources?from=2027-03-01&to=2027-03-31`)).data;
    expect(r.bookings[0].startDay).toBe('2027-03-08');
    // zurück und mitverschieben
    e1 = (await as(ana).patch(`/api/events/${ev.id}`, { opId: op(), expectedVersion: e1.version, patch: { when: timed('2027-03-08', '08:00', '12:00') } })).data;
    const moved = await as(ana).patch(`/api/events/${ev.id}`, { opId: op(), expectedVersion: e1.version, patch: { when: timed('2027-03-10', '08:30', '12:30') }, linked: 'move' });
    expect(moved.status).toBe(200);
    r = (await as(ana).get(`/api/projects/${pid}/resources?from=2027-03-01&to=2027-03-31`)).data;
    expect(r.bookings.find((x: { id: string }) => x.id === b.id)).toMatchObject({ startDay: '2027-03-10', startTime: '07:30', endTime: '13:30' });
    expect(r.shifts[0]).toMatchObject({ startDay: '2027-03-10', startTime: '08:30', endTime: '10:30', state: 'assigned' });
    const notes = (await as(gast).get('/api/notifications')).data.items.filter((n: { kind: string }) => n.kind === 'shift');
    expect(notes.length).toBeGreaterThanOrEqual(2);
  });

  it('Konflikt am neuen Ort: Vorschau nennt ihn, mitverschieben bricht alles ab (Termin bleibt)', async () => {
    const ev = (await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Abbau', when: timed('2027-04-01', '16:00', '18:00') })).data;
    await book({ startDay: '2027-04-01', startTime: '16:00', endTime: '18:00' }, { eventId: ev.id });
    await book({ startDay: '2027-04-02', startTime: '16:00', endTime: '18:00' }); // belegt den Zielslot
    const pv = (await as(ana).post(`/api/events/${ev.id}/move-preview`, { when: timed('2027-04-02', '16:00', '18:00') })).data;
    expect(pv.items[0].conflict).toMatch(/schon belegt/);
    const r = await as(ana).patch(`/api/events/${ev.id}`, { opId: op(), expectedVersion: ev.version, patch: { when: timed('2027-04-02', '16:00', '18:00') }, linked: 'move' });
    expect(r.status).toBe(422);
    expect(r.data.message).toMatch(/lässt sich nicht mitverschieben/);
    expect((await as(ana).get(`/api/events/${ev.id}`)).data.startDay).toBe('2027-04-01');
  });

  it('Briefing Arbeitsalltag B1.4: Konflikt ausdrücklich offen lassen – Rest verschiebt, Termin zeigt offene Umplanung', async () => {
    const ev = (await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Standaufbau', when: timed('2027-06-01', '08:00', '12:00') })).data;
    const busy = (await book({ startDay: '2027-06-01', startTime: '08:00', endTime: '12:00' }, { eventId: ev.id })).data;
    await book({ startDay: '2027-06-08', startTime: '08:00', endTime: '12:00' }); // belegt den Zielslot
    const s = (await as(ana).post(`/api/projects/${pid}/shifts`, { opId: op(), id: randomUUID(), title: 'Standdienst', eventId: ev.id, when: { startDay: '2027-06-01', startTime: '09:00', endTime: '11:00' } })).data;
    expect((await as(ana).get(`/api/events/${ev.id}`)).data.linkedOff).toBe(0);
    const pv = (await as(ana).post(`/api/events/${ev.id}/move-preview`, { when: timed('2027-06-08', '08:00', '12:00') })).data;
    expect(pv.items.find((x: { id: string }) => x.id === busy.id).conflict).toMatch(/schon belegt/);
    // ohne Entscheidung: alles bleibt (wie bisher)
    expect((await as(ana).patch(`/api/events/${ev.id}`, { opId: op(), expectedVersion: ev.version, patch: { when: timed('2027-06-08', '08:00', '12:00') }, linked: 'move' })).status).toBe(422);
    // Buchung bewusst offen lassen: Termin und Einsatz verschieben, Buchung bleibt am alten Tag
    const once = op();
    const body = { opId: once, expectedVersion: ev.version, patch: { when: timed('2027-06-08', '08:00', '12:00') }, linked: 'move', keepLinked: [busy.id] };
    const r = await as(ana).patch(`/api/events/${ev.id}`, body);
    expect(r.status).toBe(200);
    // Wiederholung derselben Operation: keine zweite Wirkung (A2)
    expect((await as(ana).patch(`/api/events/${ev.id}`, body)).status).toBe(200);
    const res = (await as(ana).get(`/api/projects/${pid}/resources?from=2027-06-01&to=2027-06-30`)).data;
    expect(res.bookings.find((x: { id: string }) => x.id === busy.id)).toMatchObject({ startDay: '2027-06-01' });
    expect(res.shifts.find((x: { id: string }) => x.id === s.id)).toMatchObject({ startDay: '2027-06-08', startTime: '09:00' });
    const e2 = (await as(ana).get(`/api/events/${ev.id}`)).data;
    expect(e2).toMatchObject({ startDay: '2027-06-08', linkedOff: 1 });
    // Gast/ohne Planungsrecht: keine Zahl
    const g = await as(gast).get(`/api/events/${ev.id}`);
    expect(g.status).toBe(200);
    expect(g.data.linkedOff).toBeUndefined();
  });

  it('ganztägig: Kalendertage verschieben, Uhrzeit der Buchung bleibt; Gast sieht keine Vorschau', async () => {
    const ev = (await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Messe', when: { allDay: true, startDay: '2027-05-03', endDay: '2027-05-05' } })).data;
    const b = (await book({ startDay: '2027-05-03', startTime: '06:00', endTime: '20:00' }, { eventId: ev.id })).data;
    expect((await as(gast).post(`/api/events/${ev.id}/move-preview`, { when: { allDay: true, startDay: '2027-05-10' } })).status).toBe(403);
    expect((await as(ana).patch(`/api/events/${ev.id}`, { opId: op(), expectedVersion: ev.version, patch: { when: { allDay: true, startDay: '2027-05-10', endDay: '2027-05-12' } }, linked: 'move' })).status).toBe(200);
    const r = (await as(ana).get(`/api/projects/${pid}/resources?from=2027-05-01&to=2027-05-31`)).data;
    expect(r.bookings.find((x: { id: string }) => x.id === b.id)).toMatchObject({ startDay: '2027-05-10', startTime: '06:00', endTime: '20:00' });
  });
});
