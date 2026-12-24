import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Ressourcen & Einsätze (W6/G09, ADR 0083): R1 – zwei bestätigen gleichzeitig denselben letzten Slot, genau eine
 * Buchung gewinnt; halb offene Intervalle und Puffer; Mengen; Terminabsage gibt frei; Helfer sieht nur eigene Einsätze,
 * sagt zu/ab; Helferwechsel ändert keine Rechte.
 */
dbDescribe('Ressourcen & Einsätze', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gast: User;
  let gast2: User;
  let pid: string;
  let raum: string;
  const as = (u: User) => client(app, u.cookie);
  const slot = (startTime: string, endTime: string, startDay = '2027-03-08') => ({ startDay, startTime, endTime });
  const book = (u: User, resourceId: string, when: object, extra: object = {}) => as(u).post(`/api/projects/${pid}/bookings`, { opId: op(), id: randomUUID(), resourceId, when, ...extra });
  const guest = async (email: string, name: string) => {
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email, access: 'view', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name, password: 'geheim-1234' });
    const g = { cookie: cookieFrom(acc.res), id: '' };
    g.id = (await as(g).get('/api/me')).data.user.id;
    return g;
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
    gast = await guest('helfer@extern.test', 'Hugo Helfer');
    gast2 = await guest('helga@extern.test', 'Helga Hilfe');
    raum = (await as(ana).post(`/api/projects/${pid}/resources`, { opId: op(), id: randomUUID(), name: 'Seminarraum', kind: 'room' })).data.id;
  });

  it('R1: gleichzeitige Bestätigung desselben Slots – genau eine gewinnt, die andere bekommt eine Konfliktmeldung', async () => {
    const [a, b] = await Promise.all([book(ana, raum, slot('10:00', '12:00')), book(ben, raum, slot('11:00', '13:00'))]);
    expect([a.status, b.status].sort()).toEqual([201, 422]);
    const lost = a.status === 422 ? a : b;
    expect(lost.data.code).toBe('resource_conflict');
    expect(lost.data.message).toMatch(/Seminarraum“ ist in dieser Zeit schon belegt/);
    // halb offen: bis 12 Uhr kollidiert nicht mit ab 12 Uhr (wenn die gewonnene 10–12 war, sonst 13–14)
    const won = a.status === 201 ? a.data : b.data;
    const next = won.endTime;
    expect((await book(ana, raum, { startDay: '2027-03-08', startTime: next, endTime: `${String(Number(next.slice(0, 2)) + 1).padStart(2, '0')}:00` })).status).toBe(201);
    // angefragt reserviert nichts
    expect((await book(ana, raum, slot('10:30', '11:30'), { state: 'requested' })).status).toBe(201);
  });

  it('Puffer beidseitig; Mengenressource; weniger Einheiten nur, wenn alles weiter passt; Gäste planen nicht', async () => {
    const bus = (await as(ana).post(`/api/projects/${pid}/resources`, { opId: op(), id: randomUUID(), name: 'Transporter', kind: 'vehicle', bufferMinutes: 30 })).data;
    expect((await book(ana, bus.id, slot('08:00', '09:00', '2027-03-09'))).status).toBe(201);
    const near = await book(ana, bus.id, slot('09:15', '10:00', '2027-03-09'));
    expect(near.status).toBe(422);
    expect(near.data.message).toMatch(/30 Min. Puffer/);
    expect((await book(ana, bus.id, slot('09:30', '10:00', '2027-03-09'))).status).toBe(201);
    const stuehle = (await as(ana).post(`/api/projects/${pid}/resources`, { opId: op(), id: randomUUID(), name: 'Stühle', kind: 'material', units: 50 })).data;
    expect((await book(ana, stuehle.id, slot('09:00', '17:00', '2027-03-10'), { quantity: 30 })).status).toBe(201);
    expect((await book(ana, stuehle.id, slot('13:00', '15:00', '2027-03-10'), { quantity: 20 })).status).toBe(201);
    const full = await book(ana, stuehle.id, slot('14:00', '16:00', '2027-03-10'), { quantity: 1 });
    expect(full.data.message).toMatch(/nur noch 0 von 50 frei/);
    expect((await book(ana, stuehle.id, slot('15:00', '16:00', '2027-03-10'), { quantity: 20 })).status).toBe(201);
    const less = await as(ana).patch(`/api/projects/${pid}/resources/${stuehle.id}`, { opId: op(), expectedVersion: stuehle.version, patch: { units: 40 } });
    expect(less.status).toBe(422);
    expect((await as(gast).post(`/api/projects/${pid}/resources`, { opId: op(), id: randomUUID(), name: 'x' })).status).toBe(403);
    expect((await book(gast, raum, slot('18:00', '19:00'))).status).toBe(403);
    const forGast = (await as(gast).get(`/api/projects/${pid}/resources?from=2027-03-01&to=2027-03-31`)).data;
    expect(forGast).toMatchObject({ planner: false, resources: [], bookings: [] });
  });

  it('Terminabsage gibt die Buchungen des Termins nachvollziehbar frei', async () => {
    const ev = (await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Aufbau', when: { allDay: false, startDay: '2027-03-11', startTime: '08:00', endTime: '12:00' } })).data;
    const b = await book(ana, raum, slot('08:00', '12:00', '2027-03-11'), { eventId: ev.id });
    expect(b.data).toMatchObject({ eventTitle: 'Aufbau', state: 'confirmed' });
    await as(ana).post(`/api/events/${ev.id}/cancel`, { opId: op(), reason: 'Halle gesperrt' });
    const list = (await as(ana).get(`/api/projects/${pid}/resources?from=2027-03-11&to=2027-03-11`)).data;
    expect(list.bookings.find((x: { id: string }) => x.id === b.data.id)).toMatchObject({ state: 'cancelled', cancelReason: 'Termin „Aufbau“ abgesagt' });
    // Slot ist wieder frei
    expect((await book(ben, raum, slot('09:00', '10:00', '2027-03-11'))).status).toBe(201);
    const act = JSON.stringify((await as(ana).get(`/api/projects/${pid}/activity`)).data);
    expect(act).toContain('booking-cancelled');
  });

  it('Einsätze: Helfer sieht nur eigene, sagt zu/ab; Wechsel ändert keine Rechte; Hinweis an die eingeteilte Person', async () => {
    const before = (await as(gast2).get(`/api/projects/${pid}`)).data;
    const s = await as(ana).post(`/api/projects/${pid}/shifts`, { opId: op(), id: randomUUID(), title: 'Standdienst', userId: gast.id, when: slot('09:00', '13:00', '2027-03-12'), location: 'Halle 4, Stand B12', instructions: 'Treffpunkt Eingang Nord', material: 'Flyer, Namensschild' });
    expect(s.status).toBe(201);
    expect(s.data).toMatchObject({ state: 'assigned', userName: 'Hugo Helfer' });
    await as(ana).post(`/api/projects/${pid}/shifts`, { opId: op(), id: randomUUID(), title: 'Abbau', when: slot('17:00', '19:00', '2027-03-12') });
    const mine = (await as(gast).get(`/api/projects/${pid}/resources?from=2027-03-12&to=2027-03-12`)).data;
    expect(mine.shifts.map((x: { title: string }) => x.title)).toEqual(['Standdienst']);
    expect(mine.shifts[0]).toMatchObject({ location: 'Halle 4, Stand B12', instructions: 'Treffpunkt Eingang Nord', material: 'Flyer, Namensschild' });
    expect((await as(gast).get('/api/notifications')).data.items.some((n: { kind: string; shiftId: string }) => n.kind === 'shift' && n.shiftId === s.data.id)).toBe(true);
    // fremder Helfer kann nicht antworten
    expect((await as(gast2).post(`/api/projects/${pid}/shifts/${s.data.id}/respond`, { opId: op(), expectedVersion: s.data.version, answer: 'confirmed' })).status).toBe(404);
    const yes = await as(gast).post(`/api/projects/${pid}/shifts/${s.data.id}/respond`, { opId: op(), expectedVersion: s.data.version, answer: 'confirmed' });
    expect(yes.data.state).toBe('confirmed');
    expect((await as(gast).patch(`/api/projects/${pid}/shifts/${s.data.id}`, { opId: op(), expectedVersion: yes.data.version, patch: { title: 'x' } })).status).toBe(403);
    // Wechsel an Helga: Zusage gilt nicht mehr, keine Rechteänderung
    const sw = await as(ana).patch(`/api/projects/${pid}/shifts/${s.data.id}`, { opId: op(), expectedVersion: yes.data.version, patch: { userId: gast2.id } });
    expect(sw.data).toMatchObject({ state: 'assigned', userName: 'Helga Hilfe' });
    const after = (await as(gast2).get(`/api/projects/${pid}`)).data;
    expect(after.guest).toEqual(before.guest);
    expect((await as(gast).get(`/api/projects/${pid}/resources?from=2027-03-12&to=2027-03-12`)).data.shifts).toEqual([]);
    // Verlauf der Planung nie für Helfer
    expect(JSON.stringify((await as(gast).get(`/api/projects/${pid}/activity`)).data)).not.toContain('shift-');
    // nicht im Projekt: abgelehnt
    expect((await as(ana).patch(`/api/projects/${pid}/shifts/${s.data.id}`, { opId: op(), expectedVersion: sw.data.version, patch: { userId: 'gibt-es-nicht' } })).status).toBe(422);
  });
});
