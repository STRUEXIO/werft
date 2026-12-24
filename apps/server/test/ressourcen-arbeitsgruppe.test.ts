import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Ressourcen der Arbeitsgruppe (G09, ADR 0096): Administration legt an; Projekte buchen unter derselben Sperre;
 * Konflikte über Projektgrenzen (mit Puffer); Belegung anderer Projekte nur als Zeit und Menge – nie Projekt, Termin
 * oder Buchungskennung; ändern nur die Administration; archiviert = nicht mehr buchbar.
 */
dbDescribe('Ressourcen der Arbeitsgruppe', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let admin: User;
  let ana: User;
  let ben: User;
  let pa: string;
  let pb: string;
  let saal: { id: string; version: number };
  const as = (u: User) => client(app, u.cookie);
  const book = (u: User, pid: string, startTime: string, endTime: string, extra: object = {}) =>
    as(u).post(`/api/projects/${pid}/bookings`, { opId: op(), id: randomUUID(), resourceId: saal.id, when: { startDay: '2027-03-10', startTime, endTime }, ...extra });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    ws = s.workspaceId;
    admin = { cookie: s.cookie, id: (await client(app, s.cookie).get('/api/me')).data.user.id };
    ana = await inviteNewUser(app, s.cookie, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, s.cookie, ws, 'ben@werft.test');
    for (const [u, name] of [[ana, 'Projekt A'], [ben, 'Projekt B']] as const) {
      const p = (await as(u).post(`/api/workspaces/${ws}/projects`, { opId: op(), name })).data;
      await as(u).patch(`/api/projects/${p.id}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['resources', 'events'] } });
      if (u === ana) pa = p.id;
      else pb = p.id;
    }
  });

  it('nur die Administration legt an; alle Projekte sehen sie', async () => {
    expect((await as(ana).post(`/api/workspaces/${ws}/resources`, { opId: op(), id: randomUUID(), name: 'x' })).status).toBe(403);
    const r = await as(admin).post(`/api/workspaces/${ws}/resources`, { opId: op(), id: randomUUID(), name: 'Großer Saal', kind: 'room', units: 1, bufferMinutes: 30 });
    expect(r.status).toBe(201);
    saal = r.data;
    for (const [u, pid] of [[ana, pa], [ben, pb]] as const) {
      const o = (await as(u).get(`/api/projects/${pid}/resources`)).data;
      expect(o.resources.find((x: { id: string }) => x.id === saal.id)).toMatchObject({ name: 'Großer Saal', projectId: null });
    }
    // im Projekt nicht änderbar
    expect((await as(ana).patch(`/api/projects/${pa}/resources/${saal.id}`, { opId: op(), expectedVersion: saal.version, patch: { name: 'Mein Saal' } })).status).toBe(404);
  });

  it('Konflikt über Projektgrenzen mit Puffer; andere sehen nur Zeit und Menge', async () => {
    const ev = (await as(ana).post(`/api/projects/${pa}/events`, { opId: op(), id: randomUUID(), title: 'Geheimtermin A', when: { allDay: false, startDay: '2027-03-10', startTime: '10:00', endTime: '12:00' } })).data;
    const a1 = await book(ana, pa, '10:00', '12:00', { eventId: ev.id, note: 'Notiz A' });
    expect(a1.status).toBe(201);
    const clash = await book(ben, pb, '11:00', '13:00');
    expect(clash.status).toBe(422);
    expect(clash.data.code).toBe('resource_conflict');
    expect(JSON.stringify(clash.data)).not.toMatch(/Geheimtermin|Projekt A|Notiz A/);
    expect((await book(ben, pb, '12:15', '13:00')).status).toBe(422);
    expect((await book(ben, pb, '12:30', '14:00')).status).toBe(201);
    const o = (await as(ben).get(`/api/projects/${pb}/resources?from=2027-03-10&to=2027-03-10`)).data;
    expect(o.bookings).toHaveLength(1);
    expect(o.busy).toEqual([expect.objectContaining({ resourceId: saal.id, startTime: '10:00', endTime: '12:00', quantity: 1 })]);
    const raw = JSON.stringify(o);
    expect(raw).not.toMatch(/Geheimtermin|Notiz A/);
    expect(raw).not.toContain(a1.data.id);
    expect(raw).not.toContain(pa);
    // Buchung eines anderen Projekts ist nicht änderbar
    expect((await as(ben).patch(`/api/projects/${pb}/bookings/${a1.data.id}`, { opId: op(), expectedVersion: a1.data.version, patch: { state: 'cancelled' } })).status).toBe(404);
  });

  it('Administration: Zahl der Buchungen ohne Projekte; weniger Puffer/Einheiten nur, wenn es passt; archiviert', async () => {
    const list = (await as(admin).get(`/api/workspaces/${ws}/resources`)).data.items;
    expect(list[0]).toMatchObject({ name: 'Großer Saal', upcoming: 2 });
    expect(JSON.stringify(list)).not.toMatch(/Projekt A|Projekt B/);
    // mehr Puffer würde die zweite Buchung mit der ersten kollidieren lassen
    const cur = list[0];
    expect((await as(admin).patch(`/api/workspaces/${ws}/resources/${saal.id}`, { opId: op(), expectedVersion: cur.version, patch: { bufferMinutes: 60 } })).status).toBe(422);
    const arch = await as(admin).patch(`/api/workspaces/${ws}/resources/${saal.id}`, { opId: op(), expectedVersion: cur.version, patch: { archived: true } });
    expect(arch.status).toBe(200);
    const late = await book(ana, pa, '16:00', '17:00');
    expect(late.status).toBe(422);
    expect(late.data.message).toMatch(/archiviert/);
    // archiviert: bleibt sichtbar, solange das Projekt dort Buchungen hat – sonst nicht mehr angeboten
    expect((await as(ana).get(`/api/projects/${pa}/resources`)).data.resources.find((r: { id: string }) => r.id === saal.id)).toMatchObject({ archived: true });
  });
});
