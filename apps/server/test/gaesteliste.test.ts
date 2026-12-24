import { randomUUID } from 'node:crypto';
import { beforeAll, describe, expect, it } from 'vitest';
import { guestFromForm } from '../src/modules/people/guestForm.js';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

describe('Guest information from the commitment form (ADR 0343)', () => {
  it('Number of persons, menu and food instructions', () => {
    const fields = [
      { key: 'kommen', label: 'Kommst du?', kind: 'choice' },
      { key: 'personen', label: 'Mit wie vielen Personen insgesamt?', kind: 'text' },
      { key: 'menue', label: 'Menü', kind: 'choice' },
      { key: 'essen', label: 'Essenswünsche (z. B. vegetarisch)', kind: 'text' },
    ];
    const g = guestFromForm(fields, { kommen: 'Ja, gerne', personen: 'wir sind 3', menue: 'Fisch', essen: 'Nussallergie' });
    expect(g.menu).toBe('Fisch');
    expect(g.diet).toBe('Nussallergie');
    expect(g.companions).toHaveLength(2);
    expect(guestFromForm([{ key: 'b', label: 'Begleitung (Anzahl)', kind: 'text' }], { b: '1' }).companions).toHaveLength(1);
    expect(guestFromForm([{ key: 'p', label: 'Personen', kind: 'text' }], { p: 'nur ich' })).toEqual({});
    expect(guestFromForm([{ key: 'p', label: 'Personen insgesamt', kind: 'text' }], { p: '99' }).companions).toHaveLength(20);
  });
});

/** ADR 0343: guest list (menu, notes, group, companions) and seating plan at the event – people data rights */
dbDescribe('Guest list and seating plan', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: { cookie: string; id: string }, gast: { cookie: string; id: string };
  let pid: string, eventId: string;
  const as = (u: { cookie: string }) => client(app, u.cookie);
  const regs: Record<string, { id: string; version: number }> = {};
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const setup = await setupInstance(app);
    ana = await inviteNewUser(app, setup.cookie, setup.workspaceId, 'paar@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${setup.workspaceId}/projects`, { opId: op(), name: 'Hochzeit' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'people'] } });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'trauzeugin@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Tina', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    eventId = (await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Feier', when: { allDay: false, startDay: '2027-06-19', startTime: '18:00', endTime: '23:59' } })).data.id;
    for (const name of ['Oma Erna', 'Max Muster', 'Lisa Lang']) {
      const c = (await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name })).data.contact;
      const r = (await as(ana).post(`/api/events/${eventId}/registrations`, { opId: op(), id: randomUUID(), contactId: c.id, state: name === 'Lisa Lang' ? 'requested' : 'confirmed' })).data;
      regs[name] = r;
    }
  });

  it('Guest information at the registration', async () => {
    const r = await as(ana).patch(`/api/projects/${pid}/registrations/${regs['Max Muster']!.id}`, {
      opId: op(),
      expectedVersion: regs['Max Muster']!.version,
      patch: { menu: 'Fisch', diet: 'Laktose', group: 'Freunde Bräutigam', companions: [{ id: 'k1', name: 'Mia Muster', menu: 'Kinder', child: true }] },
    });
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    expect(r.data).toMatchObject({ menu: 'Fisch', diet: 'Laktose', group: 'Freunde Bräutigam' });
    expect(r.data.companions[0]).toMatchObject({ name: 'Mia Muster', child: true, diet: '' });
    regs['Max Muster']!.version = r.data.version;
    const list = (await as(ana).get(`/api/events/${eventId}/registrations`)).data.items;
    expect(list.find((x: { id: string }) => x.id === regs['Max Muster']!.id).companions).toHaveLength(1);
  });

  it('Seat plan: Tables, seats only for confirmed, version check, cancelled lose the seat', async () => {
    const s0 = (await as(ana).get(`/api/events/${eventId}/seating`)).data;
    expect(s0).toMatchObject({ tables: [], places: {}, version: 0 });
    const max = regs['Max Muster']!.id;
    const put = (expectedVersion: number, patch: unknown) => as(ana).patch(`/api/events/${eventId}/seating`, { opId: op(), expectedVersion, patch });
    const s1 = await put(0, { menus: ['Fleisch', 'Fisch', 'Vegetarisch', 'Kinder'], tables: [{ id: 't1', name: 'Tisch 1', seats: 8 }, { id: 't2', name: 'Brauttisch', seats: 6, shape: 'long' }], places: { [max]: 't1', [`${max}:k1`]: 't1', [regs['Oma Erna']!.id]: 't2' } });
    expect(s1.status, JSON.stringify(s1.data)).toBe(200);
    expect(Object.keys(s1.data.places)).toHaveLength(3);
    expect((await put(0, { menus: [] })).status).toBe(409);
    expect((await put(1, { places: { [regs['Lisa Lang']!.id]: 't1' } })).status).toBe(422); // only requested
    expect((await put(1, { places: { [max]: 'nope' } })).status).toBe(422);
    // removing a table drops its places
    const s2 = await put(1, { tables: [{ id: 't1', name: 'Tisch 1', seats: 8 }] });
    expect(Object.keys(s2.data.places)).toHaveLength(2);
    // Max cancels → he and his companion lose their place on read
    await as(ana).patch(`/api/projects/${pid}/registrations/${max}`, { opId: op(), expectedVersion: regs['Max Muster']!.version, patch: { state: 'cancelled' } });
    expect((await as(ana).get(`/api/events/${eventId}/seating`)).data.places).toEqual({});
  });

  it('PDF and rights: Guests do not see a seating plan', async () => {
    const r = await app.request(`/api/events/${eventId}/guests.pdf`, { headers: { cookie: ana.cookie } });
    expect(r.status).toBe(200);
    expect(Buffer.from(await r.arrayBuffer()).subarray(0, 5).toString()).toBe('%PDF-');
    expect((await as(gast).get(`/api/events/${eventId}/seating`)).status).toBe(403);
    expect((await app.request(`/api/events/${eventId}/guests.pdf`, { headers: { cookie: gast.cookie } })).status).toBe(403);
    // ADR 0355: Name cards – one card per person, same rights as the guest list
    const cards = await app.request(`/api/events/${eventId}/cards.pdf`, { headers: { cookie: ana.cookie } });
    expect(cards.status).toBe(200);
    const ctext = Buffer.from(await cards.arrayBuffer()).toString('latin1');
    expect(ctext.startsWith('%PDF')).toBe(true);
    expect(ctext).toContain('Oma Erna');
    expect((await app.request(`/api/events/${eventId}/cards.pdf`, { headers: { cookie: gast.cookie } })).status).toBe(403);
  });
});

/** ADR 0349: general seating – own choice label, guest fields, table note */
dbDescribe('Seat plan without food', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: { cookie: string; id: string };
  let pid: string, eventId: string, reg: { id: string; version: number };
  const as = (u: { cookie: string }) => client(app, u.cookie);
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const setup = await setupInstance(app);
    ana = await inviteNewUser(app, setup.cookie, setup.workspaceId, 'tagung@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${setup.workspaceId}/projects`, { opId: op(), name: 'Fachtagung' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'people'] } });
    eventId = (await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Plenum', when: { allDay: false, startDay: '2027-09-10', startTime: '09:00', endTime: '17:00' } })).data.id;
    const c = (await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name: 'Dr. Weber' })).data.contact;
    reg = (await as(ana).post(`/api/events/${eventId}/registrations`, { opId: op(), id: randomUUID(), contactId: c.id, state: 'confirmed' })).data;
  });

  it('Selection “Workshop”, Power/Interpretation details, table information; PDF', async () => {
    const s = await as(ana).patch(`/api/events/${eventId}/seating`, { opId: op(), expectedVersion: 0, patch: { choiceLabel: 'Workshop', menus: ['KI in der Schule', 'Robotik'], fields: [{ id: 'f1', name: 'Strom am Platz', kind: 'check' }, { id: 'f2', name: 'Dolmetschung', kind: 'text' }], tables: [{ id: 't1', name: 'Reihe 1', seats: 12, note: 'Presse, Strom' }] } });
    expect(s.status, JSON.stringify(s.data)).toBe(200);
    expect(s.data).toMatchObject({ choiceLabel: 'Workshop', fields: [{ name: 'Strom am Platz' }, { name: 'Dolmetschung' }] });
    expect(s.data.tables[0].note).toBe('Presse, Strom');
    const r = await as(ana).patch(`/api/projects/${pid}/registrations/${reg.id}`, { opId: op(), expectedVersion: reg.version, patch: { menu: 'Robotik', extra: { f1: true, f2: 'Englisch' } } });
    expect(r.data.extra).toEqual({ f1: true, f2: 'Englisch' });
    const pdf = await app.request(`/api/events/${eventId}/guests.pdf`, { headers: { cookie: ana.cookie } });
    expect(pdf.status).toBe(200);
    // the stored PDF text is plain (Helvetica WinAnsi) – the label replaces „Menü“
    const text = Buffer.from(await pdf.arrayBuffer()).toString('latin1');
    expect(text).toContain('(Workshop)');
    expect(text).toContain('Strom am Platz: 1');
  });
});
