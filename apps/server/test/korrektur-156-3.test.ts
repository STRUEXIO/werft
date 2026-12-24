import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Card = { card: string; total: number; offset: number; items: { kind: string; id: string; title: string; reasons: { reason: string }[] }[] };

/** 0.156.3 – Nachprüfung 0.156.0, Paket 3: R156-05 Einsätze ohne Terminwerkzeug, G156-01 vollständiger Bestand je Karte. */
dbDescribe('Korrektur 0.156.3: Übersicht', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let gast: User;
  let pid: string;
  const TODAY = '2027-03-10';
  const as = (u: User) => client(app, u.cookie);
  const signals = async (u: User, extra = '') => (await as(u).get(`/api/projects/${pid}/signals?today=${TODAY}${extra}`)).data as { available: string[]; signals: Card[] };
  const card = (s: { signals: Card[] }, c: string) => s.signals.find((x) => x.card === c);
  const tools = async (t: string[]) => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    expect((await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: t } })).status).toBe(200);
  };
  let ev: string;
  let lose: string;
  let linked: string;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'partner@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Pia', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    await tools(['events', 'resources']);
    ev = randomUUID();
    await as(ana).post(`/api/projects/${pid}/events`, { opId: op(), id: ev, title: 'Vertrauliche Gala', when: { allDay: false, startDay: '2027-03-14', startTime: '18:00', endTime: '22:00' } });
    linked = randomUUID();
    await as(ana).post(`/api/projects/${pid}/shifts`, { opId: op(), id: linked, title: 'Garderobe', eventId: ev, when: { startDay: '2027-03-14', startTime: '17:30', endTime: '22:00' } });
    lose = randomUUID();
    await as(ana).post(`/api/projects/${pid}/shifts`, { opId: op(), id: lose, title: 'Aufbau', when: { startDay: '2027-03-12', startTime: '08:00', endTime: '12:00' } });
  });

  it('R156-05: nur Einsätze → Karte da, offene Einsätze ohne Termintitel', async () => {
    await tools(['resources']);
    const s = await signals(ana);
    expect(s.available).toContain('schedule');
    expect(card(s, 'schedule')!.items.map((i) => [i.id, i.title])).toEqual([
      [lose, 'Aufbau'],
      [linked, 'Garderobe'],
    ]);
    expect(JSON.stringify(s)).not.toContain('Vertrauliche Gala');
    // Gast plant keine Einsätze: keine Karte zur Auswahl ohne sichtbares Werkzeug, kein Signal
    expect(card(await signals(gast), 'schedule')).toBeUndefined();
  });

  it('R156-05: beide → verknüpfter Einsatz mit Termintitel; nur Termine → keine Einsätze; keines → keine Karte', async () => {
    await tools(['events', 'resources']);
    expect(card(await signals(ana), 'schedule')!.items.find((i) => i.id === linked)!.title).toBe('Garderobe · Vertrauliche Gala');
    await tools(['events']);
    expect(card(await signals(ana), 'schedule')).toBeUndefined(); // Termin erst am 14. – heute/morgen nichts
    expect((await signals(ana)).available).toContain('schedule');
    await tools([]);
    expect((await signals(ana)).available).not.toContain('schedule');
  });

  it('G156-01: 51 fällige Seiten – zweiter Teil über offset; derselbe Bestand', async () => {
    await tools(['docs']);
    for (let i = 0; i < 51; i++) {
      const p = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: `Seite ${String(i).padStart(2, '0')}` })).data;
      await as(ana).patch(`/api/pages/${p.id}/review`, { opId: op(), expectedVersion: p.version, patch: { reviewDue: '2027-03-01' } });
    }
    const first = card(await signals(ana), 'docs')!;
    expect(first).toMatchObject({ total: 51, offset: 0 });
    expect(first.items).toHaveLength(50);
    const second = await signals(ana, '&card=docs&offset=50');
    expect(second.signals.map((x) => x.card)).toEqual(['docs']);
    expect(card(second, 'docs')).toMatchObject({ total: 51, offset: 50 });
    expect(card(second, 'docs')!.items.map((i) => i.title)).toEqual(['Seite 50']);
    const ids = new Set([...first.items, ...card(second, 'docs')!.items].map((i) => i.id));
    expect(ids.size).toBe(51);
    // ungültige Angaben: normale Antwort
    expect((await signals(ana, '&card=kaputt&offset=-1')).signals.map((x) => x.card)).toEqual(['docs']);
  });
});
