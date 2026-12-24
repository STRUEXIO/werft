import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0139/0140 (Briefing Paket F): Stundensätze mit Gültigkeit, kontrollierte Kostenübernahme aus freigegebenen
 * Nachweisen (nie doppelt, Korrektur als Differenz, nur neueste Fassung, Vorschau-Schlüssel) und anteilige Budgets
 * (Anteil getrennt von der Gesamtsumme, kopierbar).
 */
dbDescribe('Zeitkosten und Budgetanteile', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  let line: string;
  let benEntry: { id: string; version: number };
  const as = (u: User) => client(app, u.cookie);
  const entry = (u: User, minutes: number) => as(u).post(`/api/projects/${pid}/time`, { opId: op(), id: randomUUID(), day: '2026-10-05', minutes, state: 'submitted' });
  const release = async () => (await as(ana).post(`/api/projects/${pid}/time-reports`, { opId: op(), id: randomUUID(), from: '2026-10-01', to: '2026-10-31' })).data as { id: string; number: number };
  const plan = async (r: string) => (await as(ana).get(`/api/projects/${pid}/time-reports/${r}/costs`)).data;
  const sums = async () => ((await as(ana).get(`/api/projects/${pid}/budget`)).data.lines as { id: string; sums: { actualCents: number } }[]).find((l) => l.id === line)!.sums;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Förderprojekt' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['time', 'budget'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'partner@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Pia Partner', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    gast.id = (await as(gast).get('/api/me')).data.user.id;
    line = (await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: randomUUID(), title: 'Personal', planCents: 1_000_000 })).data.id;
    benEntry = (await entry(ben, 90)).data;
    await entry(ana, 60);
  });

  it('Sätze: nur Leitung, Gültigkeit ohne Überschneidung; ohne Satz keine Übernahme', async () => {
    const r = await release();
    const p0 = await plan(r.id);
    expect(p0.missingRates.length).toBe(2);
    expect((await as(ana).post(`/api/projects/${pid}/time-reports/${r.id}/costs`, { opId: op(), lineId: line, expectedPlan: p0.planKey })).status).toBe(422);
    expect((await as(ben).get(`/api/projects/${pid}/time-rates`)).status).toBe(403);
    expect((await as(ben).post(`/api/projects/${pid}/time-rates`, { opId: op(), id: randomUUID(), userId: null, cents: 6000, validFrom: '2026-01-01', validTo: null })).status).toBe(403);
    expect((await as(ana).post(`/api/projects/${pid}/time-rates`, { opId: op(), id: randomUUID(), userId: null, cents: 6000, validFrom: '2026-01-01', validTo: null })).status).toBe(201);
    expect((await as(ana).post(`/api/projects/${pid}/time-rates`, { opId: op(), id: randomUUID(), userId: ben.id, cents: 8000, validFrom: '2026-10-01', validTo: null })).status).toBe(201);
    expect((await as(ana).post(`/api/projects/${pid}/time-rates`, { opId: op(), id: randomUUID(), userId: ben.id, cents: 9000, validFrom: '2026-10-15', validTo: '2026-12-31' })).status).toBe(422);
    expect((await as(ana).post(`/api/projects/${pid}/time-rates`, { opId: op(), id: randomUUID(), userId: gast.id, cents: 1, validFrom: '2026-01-01', validTo: null })).status).toBe(422);
  });

  it('Übernahme: Vorschau, einmalig, Wiederholung gleich; Korrektur als Differenz nur aus der neuesten Fassung', async () => {
    const r = ((await as(ana).get(`/api/projects/${pid}/time?from=2026-10-01&to=2026-10-31`)).data.reports as { id: string; supersededBy: unknown }[]).find((x) => !x.supersededBy)!;
    const p = await plan(r.id);
    expect(p.missingRates).toEqual([]);
    expect(p.totalCents).toBe(12_000 + 6_000);
    const opId = op();
    const t = await as(ana).post(`/api/projects/${pid}/time-reports/${r.id}/costs`, { opId, lineId: line, expectedPlan: p.planKey });
    expect(t.status).toBe(201);
    expect((await as(ana).post(`/api/projects/${pid}/time-reports/${r.id}/costs`, { opId, lineId: line, expectedPlan: p.planKey })).data.expenseId).toBe(t.data.expenseId);
    expect((await sums()).actualCents).toBe(18_000);
    // nichts doppelt
    const again = await plan(r.id);
    expect(again).toMatchObject({ skipped: 2, totalCents: 0 });
    expect((await as(ana).post(`/api/projects/${pid}/time-reports/${r.id}/costs`, { opId: op(), lineId: line, expectedPlan: again.planKey })).status).toBe(422);
    // Korrektur: 90 → 60 Minuten, neue Fassung; die alte lässt sich nicht mehr übernehmen
    await as(ben).patch(`/api/projects/${pid}/time/${benEntry.id}`, { opId: op(), expectedVersion: benEntry.version, patch: { minutes: 60 }, reason: 'Pause abgezogen' });
    const r2 = await release();
    expect((await as(ana).get(`/api/projects/${pid}/time-reports/${r.id}/costs`)).status).toBe(422);
    const p2 = await plan(r2.id);
    expect(p2).toMatchObject({ correctionCents: -4_000, newCents: 0, skipped: 1 });
    // Planänderung zwischen Vorschau und Ausführung wird erkannt
    const rates = (await as(ana).get(`/api/projects/${pid}/time-rates`)).data.items as { id: string; userId: string | null; version: number }[];
    const benRate = rates.find((x) => x.userId === ben.id)!;
    await as(ana).patch(`/api/projects/${pid}/time-rates/${benRate.id}`, { opId: op(), expectedVersion: benRate.version, patch: { cents: 8400 } });
    const stale = await as(ana).post(`/api/projects/${pid}/time-reports/${r2.id}/costs`, { opId: op(), lineId: line, expectedPlan: p2.planKey });
    expect(stale.status).toBe(409);
    const ok = await as(ana).post(`/api/projects/${pid}/time-reports/${r2.id}/costs`, { opId: op(), lineId: line, expectedPlan: stale.data.current.planKey });
    expect(ok.status).toBe(201);
    expect((await sums()).actualCents).toBe(18_000 + (8_400 - 12_000));
    const budget = (await as(ana).get(`/api/projects/${pid}/budget`)).data;
    expect(JSON.stringify(budget)).toContain(`Korrektur Arbeitszeit (Nachweis Nr. ${r2.number})`);
  });

  it('Anteilige Budgets: Anteil getrennt von der Gesamtsumme, Verknüpfung entsteht, Duplikat übernimmt', async () => {
    const task = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Technik' })).data.id as string;
    const set = await as(ana).put(`/api/projects/${pid}/budget/lines/${line}/allocations/${task}`, { opId: op(), cents: 120_000, note: 'Beamer und Ton' });
    expect(set.status).toBe(200);
    expect(set.data.allocatedCents).toBe(120_000);
    expect(set.data.tasks).toEqual([{ id: task, title: 'Technik', shareCents: 120_000, shareNote: 'Beamer und Ton' }]);
    const costs = (await as(ana).get(`/api/tasks/${task}/costs`)).data;
    expect(costs.lines[0]).toMatchObject({ id: line, planCents: 1_000_000, linked: true });
    expect(costs.lines[0].tasks[0].shareCents).toBe(120_000);
    expect((await as(gast).put(`/api/projects/${pid}/budget/lines/${line}/allocations/${task}`, { opId: op(), cents: 1 })).status).toBeGreaterThanOrEqual(403);
    const copy = (await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Förderprojekt 2' })).data.id as string;
    const cl = (await as(ana).get(`/api/projects/${copy}/budget`)).data.lines[0];
    expect(cl.allocatedCents).toBe(120_000);
    const off = await as(ana).put(`/api/projects/${pid}/budget/lines/${line}/allocations/${task}`, { opId: op(), cents: null });
    expect(off.data.allocatedCents).toBe(0);
    expect(off.data.tasks[0].shareCents).toBeNull();
  });
});
