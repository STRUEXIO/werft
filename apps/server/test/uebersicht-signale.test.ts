import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Card = { card: string; total: number; items: { kind: string; id: string; title: string; reasons: { reason: string; n?: number }[]; target?: { kind: string; id: string } }[] };

/**
 * 0.155 (ADR 0157): Signale der Werkzeuge auf der Übersicht – nur Sichtbares, kein Signal aus abgeschalteten Werkzeugen,
 * ein Objekt je Karte mit allen Gründen, Termin und Einsätze zusammen, Bereichsfilter, Karten nur von der Leitung
 * eingestellt (persönliches „Jetzt wichtig“ bleibt getrennt).
 */
dbDescribe('Übersicht: Signale der Werkzeuge', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  let intern: string;
  const TODAY = '2027-03-10';
  const as = (u: User) => client(app, u.cookie);
  const signals = async (u: User, area?: string) => (await as(u).get(`/api/projects/${pid}/signals?today=${TODAY}${area ? `&area=${area}` : ''}`)).data as { cards: string[]; available: string[]; configured: boolean; signals: Card[] };
  const card = (s: { signals: Card[] }, c: string) => s.signals.find((x) => x.card === c);
  const patch = async (u: User, p: Record<string, unknown>) => {
    const cur = (await as(ana).get(`/api/projects/${pid}`)).data;
    return as(u).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: cur.version, patch: p });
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
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'partner@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Pia Partner', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    const area = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Intern' })).data;
    await as(ana).patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    intern = area.id;
  });

  it('kleines Projekt: keine Karten, keine leeren Kacheln', async () => {
    expect(await signals(ana)).toEqual({ cards: [], available: [], configured: false, signals: [] });
  });

  it('Wissenspflege: fällige Seiten nur für Sichtbares; Werkzeug aus = kein Signal, wieder an = heutiger Stand', async () => {
    await patch(ana, { tools: ['docs'] });
    const page = async (title: string, due: string, areaId?: string) => {
      const p = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title, ...(areaId ? { areaId } : {}) })).data;
      await as(ana).patch(`/api/pages/${p.id}/review`, { opId: op(), expectedVersion: p.version, patch: { reviewDue: due } });
      return p.id as string;
    };
    const faellig = await page('Hausordnung', '2027-03-01');
    await page('Später', '2027-04-01');
    const geheim = await page('Gehaltsrahmen', '2027-02-01', intern);
    expect(card(await signals(ana), 'docs')?.items.map((i) => i.id)).toEqual([geheim, faellig]);
    // Ben sieht den Teambereich nicht: kein Eintrag, keine Zahl „1 verborgen“
    const b = card(await signals(ben), 'docs')!;
    expect(b).toMatchObject({ total: 1, items: [{ id: faellig, reasons: [{ reason: 'reviewDue' }] }] });
    // Bereichsfilter wie die Bereichsleiste
    expect(card(await signals(ana, 'allgemein'), 'docs')?.total).toBe(1);
    await patch(ana, { tools: [] });
    expect((await signals(ana)).signals).toEqual([]);
    await patch(ana, { tools: ['docs'] });
    expect(card(await signals(ana), 'docs')?.total).toBe(2);
  });

  it('Termine: heute/morgen; offene Einsätze am selben Termin als EIN Eintrag mit beiden Gründen', async () => {
    await patch(ana, { tools: ['docs', 'events', 'resources'] });
    const ev = randomUUID();
    await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: ev, title: 'Workshop', when: { allDay: false, startDay: '2027-03-11', startTime: '09:00', endTime: '12:00' } });
    await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: randomUUID(), title: 'Nächste Woche', when: { allDay: true, startDay: '2027-03-17' } });
    for (let i = 0; i < 2; i++) await as(ana).post(`/api/projects/${pid}/shifts`, { opId: op(), id: randomUUID(), title: 'Einlass', eventId: ev, when: { startDay: '2027-03-11', startTime: '08:30', endTime: '12:00' } });
    const lose = randomUUID();
    await as(ana).post(`/api/projects/${pid}/shifts`, { opId: op(), id: lose, title: 'Aufbau', when: { startDay: '2027-03-14', startTime: '10:00', endTime: '14:00' } });
    const s = card(await signals(ana), 'schedule')!;
    expect(s.items).toEqual([
      { kind: 'event', id: ev, title: 'Workshop', day: '2027-03-11', time: '09:00', reasons: [{ reason: 'tomorrow' }, { reason: 'openShifts', n: 2 }] },
      { kind: 'shift', id: lose, title: 'Aufbau', day: '2027-03-14', time: '10:00', reasons: [{ reason: 'openShift' }], action: 'assign' },
    ]);
    // Gäste planen keine Einsätze: nur der Termin, ohne Einsatzzahl
    const g = card(await signals(gast), 'schedule')!;
    expect(g.items.map((i) => [i.id, i.reasons.map((r) => r.reason)])).toEqual([[ev, ['tomorrow']]]);
    // ADR 0168: wer nicht planen darf, bekommt keine Zuordnungsaktion
    expect(g.items.some((i) => 'action' in i)).toBe(false);
  });

  it('Budget/Ziele: nur Leitung und Mitglieder; Gast bekommt diese Karten nicht einmal zur Auswahl', async () => {
    await patch(ana, { tools: ['docs', 'events', 'resources', 'budget', 'goals'] });
    const line = randomUUID();
    await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: line, title: 'Standbau', planCents: 100000 });
    await as(ana).post(`/api/projects/${pid}/budget/lines/${line}/commitments`, { opId: op(), id: randomUUID(), title: 'Auftrag', amountCents: 60000, date: '2027-01-15' });
    await as(ana).post(`/api/projects/${pid}/budget/lines/${line}/commitments`, { opId: op(), id: randomUUID(), title: 'Nachtrag', amountCents: 50000, date: '2027-01-20' });
    const goal = randomUUID();
    await as(ana).post(`/api/projects/${pid}/goals`, { opId: op(), id: goal, title: '30 Schulen', dueDate: '2027-03-01' });
    const risk = randomUUID();
    await as(ana).post(`/api/projects/${pid}/risks`, { opId: op(), id: risk, title: 'Referentin fällt aus', probability: 3, severity: 2, nextReview: '2026-01-10' });
    const s = await signals(ana);
    expect(card(s, 'budget')!.items).toEqual([{ kind: 'line', id: line, title: 'Standbau', day: null, time: null, reasons: [{ reason: 'openCommitments', n: 2 }, { reason: 'overPlan' }] }]);
    expect(card(s, 'goals')!.items.map((i) => [i.id, i.reasons.map((r) => r.reason)])).toEqual([
      [risk, ['riskReview', 'riskNoMeasure']],
      [goal, ['goalDue']],
    ]);
    expect(card(await signals(ben), 'budget')?.total).toBe(1);
    const g = await signals(gast);
    expect(g.available).not.toContain('budget');
    expect(g.available).not.toContain('goals');
    expect(card(g, 'budget')).toBeUndefined();
    // Maßnahme angelegt → „ohne Maßnahme“ entfällt, Prüfung bleibt
    await as(ana).post(`/api/projects/${pid}/risks/${risk}/measures`, { opId: op(), title: 'Ersatz anfragen' });
    expect(card(await signals(ana), 'goals')!.items.find((i) => i.id === risk)!.reasons.map((r) => r.reason)).toEqual(['riskReview']);
  });

  it('Rollen: nur ausdrücklich benötigte (ohne Person) an sichtbaren Aufgaben, nur mit Personendaten-Recht', async () => {
    await patch(ana, { tools: ['docs', 'events', 'resources', 'budget', 'goals', 'people'] });
    const list = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data.lists[0].id;
    const task = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Catering klären', listId: list })).data.id;
    const role = randomUUID();
    expect((await as(ana).post(`/api/projects/${pid}/link-roles`, { opId: op(), id: role, contactId: null, target: { kind: 'task', id: task }, role: 'Ansprechperson Küche' })).status).toBe(201);
    expect(card(await signals(ana), 'people')!.items).toEqual([{ kind: 'role', id: role, title: 'Ansprechperson Küche', day: null, time: null, reasons: [{ reason: 'roleOpen' }], target: { kind: 'task', id: task, title: 'Catering klären' }, action: 'fillRole' }]);
    // Ben hat kein Personendaten-Recht
    expect(card(await signals(ben), 'people')).toBeUndefined();
  });

  it('Übersicht anpassen: nur die Leitung; Auswahl und Reihenfolge, zurücksetzen = Vorauswahl', async () => {
    expect((await patch(ben, { overviewCards: ['docs'] })).status).toBe(403);
    expect((await patch(ana, { overviewCards: ['goals', 'docs', 'goals'] })).status).toBe(200);
    const s = await signals(ana);
    expect(s).toMatchObject({ configured: true, cards: ['goals', 'docs'] });
    expect(s.signals.map((x) => x.card)).toEqual(['goals', 'docs']);
    // Ausblenden ändert weder Werkzeug noch Rechte
    expect((await as(ana).get(`/api/projects/${pid}`)).data.tools).toContain('budget');
    expect((await as(ana).get(`/api/projects/${pid}/budget`)).status).toBe(200);
    // abgeschaltetes Werkzeug fällt aus der Auswahl
    await patch(ana, { tools: ['docs', 'events', 'resources', 'budget', 'people'] });
    expect((await signals(ana)).cards).toEqual(['docs']);
    expect((await patch(ana, { overviewCards: null })).status).toBe(200);
    expect(await signals(ana)).toMatchObject({ configured: false, cards: ['schedule', 'budget', 'docs', 'people'] });
    expect((await patch(ana, { overviewCards: ['kaputt'] })).status).toBe(400);
  });
});
