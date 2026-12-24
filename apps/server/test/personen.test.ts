import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Reg = { id: string; contactId: string; state: string; version: number; contactName: string; waitlistPosition: number | null; attended: boolean | null };

/**
 * Persons & Participation (W6, ADR 0080): Contact ≠ Account ≠ Participation; separate right for personal data;
 * places without overbooking (parallel), waiting list with order and explicit follow-up; registration from
 * receipt; events and history without personal data; deletion removed registrations.
 */
dbDescribe('Persons and Participation', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User; // Manager
  let ben: User; // Member (coordination)
  let gast: User;
  let pid: string;
  let eventId: string;
  const as = (u: User) => client(app, u.cookie);
  const contact = async (name: string, email?: string) => (await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name, ...(email ? { email } : {}) })).data;
  const regs = async (u: User = ana) => (await as(u).get(`/api/events/${eventId}/registrations`)).data as { items: Reg[]; capacity: number | null; seats: { confirmed: number; requested: number; waitlist: number } };
  const register = (contactId: string, state = 'requested') => as(ana).post(`/api/events/${eventId}/registrations`, { opId: op(), id: randomUUID(), contactId, state });

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Workshop' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'people', 'intake'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'helfer@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Hugo Helfer', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    gast.id = (await as(gast).get('/api/me')).data.user.id;
    eventId = (await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Robotik-Workshop', when: { allDay: false, startDay: '2027-05-10', startTime: '09:00', endTime: '16:00' } })).data.id;
  });

  it('separate right: line yes, member only after activation, guest never; same address = checking information', async () => {
    const c = await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name: 'Lena Lehrerin', email: 'Lena@Schule.test', organization: 'Schule Nord' });
    expect(c.status).toBe(201);
    expect(c.data.contact.email).toBe('lena@schule.test');
    const twin = await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name: 'L. Lehrerin', email: 'lena@schule.test' });
    expect(twin.data.similar).toEqual([{ id: c.data.contact.id, name: 'Lena Lehrerin' }]); // No merger
    expect((await as(ben).get(`/api/projects/${pid}/people`)).status).toBe(403);
    expect((await as(gast).get(`/api/projects/${pid}/people`)).status).toBe(403);
    expect((await as(ben).get(`/api/projects/${pid}/people/access`)).data).toEqual({ allowed: false, userIds: [], retentionDays: null });
    expect((await as(ben).put(`/api/projects/${pid}/people/access`, { opId: op(), userIds: [ben.id] })).status).toBe(403);
    expect((await as(ana).put(`/api/projects/${pid}/people/access`, { opId: op(), userIds: [gast.id] })).status).toBe(422);
    expect((await as(ana).put(`/api/projects/${pid}/people/access`, { opId: op(), userIds: [ben.id] })).status).toBe(200);
    expect((await as(ben).get(`/api/projects/${pid}/people`)).data.items).toHaveLength(2);
    // Guest sees the date, but no registrations – only numbers
    expect((await as(gast).get(`/api/events/${eventId}/registrations`)).status).toBe(403);
    // History and events without personal data
    expect(JSON.stringify((await as(gast).get(`/api/projects/${pid}/activity`)).data)).not.toContain('Lena');
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const evs = await db.select().from(schema.event).where(eq(schema.event.type, 'people.changed'));
    expect(JSON.stringify(evs)).not.toContain('Lena');
  });

  it('ADR 0250: further contact channels and profile picture – image only by address, only with right, invalid images rejected', async () => {
    const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
    const c = (await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name: 'Mia Mentorin', mobile: '+49 170 1234567', website: 'https://mia.test', address: 'Hafenstr. 1, Hafenstadt', extraLabel: 'Signal', extraValue: '@mia', photo: PNG })).data.contact;
    expect(c).toMatchObject({ mobile: '+49 170 1234567', website: 'https://mia.test', extraLabel: 'Signal' });
    expect(c.photoUrl).toMatch(new RegExp(`^/api/projects/${pid}/people/${c.id}/photo\\?v=`));
    expect(JSON.stringify(c)).not.toContain('base64');
    expect((await as(ana).get(c.photoUrl)).status).toBe(200);
    expect((await as(gast).get(c.photoUrl)).status).toBe(403);
    expect((await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name: 'X', website: 'javascript:alert(1)' })).status).toBe(400);
    const fake = 'data:image/png;base64,' + Buffer.from('kein Bild').toString('base64');
    expect((await as(ana).patch(`/api/projects/${pid}/people/${c.id}`, { opId: op(), expectedVersion: c.version, patch: { photo: fake } })).status).toBe(422);
    const removed = await as(ana).patch(`/api/projects/${pid}/people/${c.id}`, { opId: op(), expectedVersion: c.version, patch: { photo: null } });
    expect(removed.data.photoUrl).toBeNull();
    await as(ana).del(`/api/projects/${pid}/people/${c.id}`, { opId: op() });
  });
  it('Places: parallel confirmation does not overbook; waiting list with order; advance explicitly; capacity never among confirmed', async () => {
    const e = (await as(ana).get(`/api/events/${eventId}`)).data;
    expect((await as(ana).patch(`/api/events/${eventId}`, { opId: op(), expectedVersion: e.version, patch: { capacity: 2 } })).data.capacity).toBe(2);
    const people = await Promise.all(['Ada', 'Bo', 'Cem', 'Dina'].map((n) => contact(n)));
    const results = await Promise.all(people.map((c) => register(c.contact.id, 'confirmed')));
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect(results.filter((r) => r.status === 422)).toHaveLength(2);
    expect((await regs()).seats).toEqual({ confirmed: 2, requested: 0, waitlist: 0 });
    // the others: requested → waiting list (order entry)
    const rest = people.filter((c) => !results.find((r) => r.status === 201 && r.data.contactId === c.contact.id));
    for (const c of rest) {
      const r = await register(c.contact.id);
      expect((await as(ana).patch(`/api/projects/${pid}/registrations/${r.data.id}`, { opId: op(), expectedVersion: r.data.version, patch: { state: 'confirmed' } })).status).toBe(422);
      await as(ana).patch(`/api/projects/${pid}/registrations/${r.data.id}`, { opId: op(), expectedVersion: r.data.version, patch: { state: 'waitlist' } });
      await new Promise((ok) => setTimeout(ok, 5));
    }
    let list = await regs();
    expect(list.items.filter((x) => x.state === 'waitlist').map((x) => `${x.waitlistPosition}:${x.contactName}`)).toEqual([`1:${rest[0]!.contact.name}`, `2:${rest[1]!.contact.name}`]);
    expect((await register(people[0]!.contact.id)).status).toBe(422); // Double
    // Advance without a free space: no
    expect((await as(ana).post(`/api/events/${eventId}/promote`, { opId: op() })).status).toBe(422);
    // Capacity not under confirmed
    const e2 = (await as(ana).get(`/api/events/${eventId}`)).data;
    expect((await as(ana).patch(`/api/events/${eventId}`, { opId: op(), expectedVersion: e2.version, patch: { capacity: 1 } })).status).toBe(422);
    // Someone says off - space is free, but no one moves silently
    const conf = list.items.find((x) => x.state === 'confirmed')!;
    await as(ana).patch(`/api/projects/${pid}/registrations/${conf.id}`, { opId: op(), expectedVersion: conf.version, patch: { state: 'cancelled' } });
    expect((await regs()).seats).toEqual({ confirmed: 1, requested: 0, waitlist: 2 });
    const pr = await as(ana).post(`/api/events/${eventId}/promote`, { opId: op() });
    expect(pr.data).toMatchObject({ state: 'confirmed', contactName: rest[0]!.contact.name });
    list = await regs();
    expect(list.seats).toEqual({ confirmed: 2, requested: 0, waitlist: 1 });
    // Presence only in confirmed
    const c1 = list.items.find((x) => x.state === 'confirmed')!;
    const at = await as(ana).patch(`/api/projects/${pid}/registrations/${c1.id}`, { opId: op(), expectedVersion: c1.version, patch: { attended: true } });
    expect(at.data.attended).toBe(true);
    const w = list.items.find((x) => x.state === 'waitlist')!;
    expect((await as(ana).patch(`/api/projects/${pid}/registrations/${w.id}`, { opId: op(), expectedVersion: w.version, patch: { attended: true } })).status).toBe(422);
    // All who see the date (only numbers)
    expect((await as(gast).get(`/api/events/${eventId}`)).data).toMatchObject({ capacity: 2, seats: { confirmed: 2, waitlist: 1 } });
  });

  it('Login from receipt: Contact from sender, origin, assigned process; deletion removed logins', async () => {
    const id = randomUUID();
    await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id, subject: 'Anmeldung Robotik', senderName: 'Mara Muster', senderEmail: 'mara@familie.test' });
    const r = await as(ana).post(`/api/intake/${id}/registration`, { opId: op(), eventId, registrationId: randomUUID() });
    expect(r.status).toBe(201);
    expect(r.data).toMatchObject({ contact: { name: 'Mara Muster', email: 'mara@familie.test', sourceIntakeId: id }, registration: { state: 'requested', intakeItemId: id } });
    expect((await as(ana).get(`/api/intake/${id}`)).data.item?.state ?? (await as(ana).get(`/api/intake/${id}`)).data.state).toBe('assigned');
    const links = (await as(ana).get(`/api/projects/${pid}/links?kind=intake&id=${id}`)).data.items as { kind: string }[];
    expect(links.map((l) => l.kind)).toContain('event');
    // second takeover of the same person: double → rejected, nothing laid out
    const again = await as(ana).post(`/api/intake/${id}/registration`, { opId: op(), eventId, contactId: r.data.contact.id, registrationId: randomUUID() });
    expect(again.status).toBe(422);
    // without personal rights no acceptance (Ben has received, unlocked)
    await as(ana).put(`/api/projects/${pid}/people/access`, { opId: op(), userIds: [] });
    expect((await as(ben).post(`/api/intake/${id}/registration`, { opId: op(), eventId, registrationId: randomUUID() })).status).toBe(403);
    // Delete: Contact and login away, occupancy recounted
    const before = (await regs()).seats.requested;
    expect((await as(ana).del(`/api/projects/${pid}/people/${r.data.contact.id}`, { opId: op() })).status).toBe(200);
    expect((await regs()).seats.requested).toBe(before - 1);
    expect((await as(ana).get(`/api/projects/${pid}/people/${r.data.contact.id}`)).status).toBe(404);
  });

  it('Export (CSV without formulas) only with right; retention period deletes after the last date', async () => {
    const evil = await contact('=HYPERLINK("x")', 'evil@test.test');
    await register(evil.contact.id);
    const res = await app.request(`/api/events/${eventId}/registrations.csv`, { headers: { cookie: ana.cookie } });
    expect(res.status).toBe(200);
    expect(res.headers.get('content-disposition')).toMatch(/attachment/);
    const body = await res.text();
    expect(body).toContain("'=HYPERLINK");
    expect(body.split('\r\n')[0]).toContain('Name;E-Mail');
    expect((await app.request(`/api/events/${eventId}/registrations.csv`, { headers: { cookie: gast.cookie } })).status).toBe(403);
    expect((await app.request(`/api/projects/${pid}/people/export.csv`, { headers: { cookie: ana.cookie } })).status).toBe(200);
    // Deadline: 30 days after the last event (10.05.2027)
    expect((await as(ana).put(`/api/projects/${pid}/people/access`, { opId: op(), userIds: [], retentionDays: 30 })).data.retentionDays).toBe(30);
    expect((await as(ana).put(`/api/projects/${pid}/people/access`, { opId: op(), userIds: [], retentionDays: 5 })).status).toBe(400);
    const { purgePeople } = await import('../src/modules/people/service.js');
    // on 01.06.2027: who is registered on the event (10.05.), stays (only 22 days); contacts without event since today are due
    const withReg = new Set((await regs()).items.map((r) => r.contactId));
    await purgePeople('2027-06-01');
    const left = (await as(ana).get(`/api/projects/${pid}/people`)).data.items as { id: string }[];
    expect(new Set(left.map((c) => c.id))).toEqual(withReg);
    await purgePeople('2027-06-20');
    expect((await as(ana).get(`/api/projects/${pid}/people`)).data.items).toHaveLength(0);
    expect((await regs()).items).toHaveLength(0);
  });
});
