import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Item = { kind: string; id: string; reasons: { reason: string }[]; action?: string };

/**
 * ADR 0168 (Briefing „Zusammenhänge“ W2): vom Hinweis zur Handlung. Fehlende Sätze → „Sätze ergänzen“, danach offene
 * Kostenübernahme → „Kosten übernehmen“; die Handlung bucht nichts selbst, wiederholtes Übernehmen bucht einmal, danach
 * verschwindet der Grund. Mitglieder ohne Leitungsrecht bekommen weder Karte noch Handlung.
 */
dbDescribe('W2: Signale mit Handlung', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User;
  let ben: User;
  let pid: string;
  let line: string;
  const TODAY = '2026-11-02';
  const as = (u: User) => client(app, u.cookie);
  const time = async (u: User) => ((await as(u).get(`/api/projects/${pid}/signals?today=${TODAY}`)).data.signals as { card: string; items: Item[] }[]).find((c) => c.card === 'time');

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Förderprojekt' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['time', 'budget'] } });
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    line = (await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: randomUUID(), title: 'Personal', planCents: 1_000_000 })).data.id;
    await as(ben).post(`/api/projects/${pid}/time`, { opId: op(), id: randomUUID(), day: '2026-10-05', minutes: 90, state: 'submitted' });
    await as(ana).post(`/api/projects/${pid}/time-reports`, { opId: op(), id: randomUUID(), from: '2026-10-01', to: '2026-10-31' });
  });

  it('fehlende Sätze → „Sätze ergänzen“; nur für die Leitung', async () => {
    const c = (await time(ana))!;
    expect(c.items).toEqual([expect.objectContaining({ kind: 'report', reasons: [{ reason: 'missingRates', n: 1 }], action: 'rates' })]);
    expect(await time(ben)).toBeUndefined();
  });

  it('Satz da → „Kosten übernehmen“; Handlung bucht nichts, Übernahme einmalig, danach kein Grund mehr', async () => {
    await as(ana).post(`/api/projects/${pid}/time-rates`, { opId: op(), id: randomUUID(), userId: null, cents: 6000, validFrom: '2026-01-01', validTo: null });
    const item = (await time(ana))!.items[0]!;
    expect(item).toMatchObject({ reasons: [{ reason: 'costOpen' }], action: 'costs' });
    const sums = async () => ((await as(ana).get(`/api/projects/${pid}/budget`)).data.lines as { id: string; sums: { actualCents: number } }[]).find((l) => l.id === line)!.sums.actualCents;
    expect(await sums()).toBe(0);
    const plan = (await as(ana).get(`/api/projects/${pid}/time-reports/${item.id}/costs`)).data;
    expect((await as(ana).post(`/api/projects/${pid}/time-reports/${item.id}/costs`, { opId: op(), lineId: line, expectedPlan: plan.planKey })).status).toBe(201);
    // zweiter Versuch mit dem alten Plan: keine zweite Buchung
    expect((await as(ana).post(`/api/projects/${pid}/time-reports/${item.id}/costs`, { opId: op(), lineId: line, expectedPlan: plan.planKey })).status).not.toBe(201);
    expect(await sums()).toBe(9_000);
    expect(await time(ana)).toBeUndefined();
  });
});
