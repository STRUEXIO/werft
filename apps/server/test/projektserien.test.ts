import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Projektserien (G16, ADR 0093): neue Ausgabe nummeriert fortlaufend (Quelle wird Ausgabe 1), auch aus einer
 * späteren Ausgabe; Planungsstruktur (Budgetplan, Ressourcen, Ziele, Risiken, Maßnahmen-Verknüpfung) kommt mit, aber
 * nie Zusagen/Ausgaben, Buchungen, Messwerte, Prüfungen oder Gast-Freigaben; Vorlagen ohne Beträge.
 */
dbDescribe('Projektserien', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Sommerfest 2026' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['goals', 'budget', 'resources'] } });
    const line = (await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: randomUUID(), title: 'Bühne', planCents: 250000 })).data;
    const lineId = line.id ?? line.line?.id;
    await as(ana).post(`/api/projects/${pid}/budget/lines/${lineId}/expenses`, { opId: op(), id: randomUUID(), title: 'Anzahlung', amountCents: 50000, date: '2026-05-01' });
    await as(ana).post(`/api/projects/${pid}/resources`, { opId: op(), id: randomUUID(), name: 'Pavillon', kind: 'material', units: 4 });
    const g = (await as(ana).post(`/api/projects/${pid}/goals`, { opId: op(), id: randomUUID(), title: '500 Gäste', unit: 'Gäste', target: 500, dueDate: '2026-07-01' })).data;
    await as(ana).post(`/api/projects/${pid}/goals/${g.id}/measurements`, { opId: op(), id: randomUUID(), value: 420, date: '2026-07-02' });
    await as(ana).post(`/api/projects/${pid}/goals/${g.id}/measures`, { opId: op(), title: 'Plakate aufhängen' });
    const r = (await as(ana).post(`/api/projects/${pid}/risks`, { opId: op(), id: randomUUID(), title: 'Regen', probability: 2, severity: 3 })).data;
    await as(ana).patch(`/api/projects/${pid}/risks/${r.id}`, { opId: op(), expectedVersion: r.version, patch: { shared: true } });
    await as(ana).post(`/api/projects/${pid}/risks/${r.id}/review`, { opId: op(), expectedVersion: r.version + 1, probability: 1, severity: 3, state: 'watching', nextReview: null, note: 'Zelt bestellt' });
  });

  it('Vorschau zählt die Struktur und nennt die nächste Ausgabe', async () => {
    const info = (await as(ana).get(`/api/projects/${pid}/duplicate-info`)).data;
    expect(info.counts).toMatchObject({ budgetLines: 1, resources: 1, goals: 1, risks: 1 });
    expect(info).toMatchObject({ nextEdition: 2, inSeries: false });
  });

  it('neue Ausgabe: Nummern 1, 2, 3; Struktur ohne Buchungen, Messwerte, Prüfungen, Freigaben', async () => {
    const e2 = await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Sommerfest 2027', series: true, shiftTo: null });
    expect(e2.status).toBe(201);
    expect(e2.data.series).toMatchObject({ id: pid, edition: 2 });
    expect((await as(ana).get(`/api/projects/${pid}`)).data.project?.series ?? (await as(ana).get(`/api/projects/${pid}`)).data.series).toMatchObject({ id: pid, edition: 1 });
    const b = (await as(ana).get(`/api/projects/${e2.data.id}/budget`)).data;
    expect(b.lines).toHaveLength(1);
    expect(b.lines[0]).toMatchObject({ title: 'Bühne' });
    expect(b.totals).toMatchObject({ planCents: 250000, actualCents: 0, committedCents: 0 });
    const res = (await as(ana).get(`/api/projects/${e2.data.id}/resources`)).data;
    expect(JSON.stringify(res)).toContain('Pavillon');
    const goals = (await as(ana).get(`/api/projects/${e2.data.id}/goals`)).data;
    expect(goals.goals[0]).toMatchObject({ title: '500 Gäste', target: 500, state: 'open', shared: false, measurements: [] });
    expect(goals.goals[0].measures.total).toBe(1);
    // letzte Einschätzung als Ausgangslage, Stand wieder offen
    expect(goals.risks[0]).toMatchObject({ title: 'Regen', probability: 1, severity: 3, state: 'open', shared: false });
    expect(goals.risks[0].reviews.filter((r: { note: string | null }) => r.note === 'Zelt bestellt')).toHaveLength(0);
    // dritte Ausgabe aus der zweiten – fortlaufend
    const info3 = (await as(ana).get(`/api/projects/${e2.data.id}/duplicate-info`)).data;
    expect(info3).toMatchObject({ nextEdition: 3, inSeries: true });
    const e3 = await as(ana).post(`/api/projects/${e2.data.id}/duplicate`, { opId: op(), name: 'Sommerfest 2028', series: true });
    expect(e3.data.series).toEqual({ id: pid, edition: 3 });
    // aus der ersten erneut: nächste freie Nummer, nicht 2
    const e4 = await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Sommerfest 2029', series: true });
    expect(e4.data.series.edition).toBe(4);
    // ohne Serie: kein Serienmerkmal; ohne Struktur: nichts davon
    const plain = await as(ana).post(`/api/projects/${e2.data.id}/duplicate`, { opId: op(), name: 'Kopie', include: { structure: false } });
    expect(plain.data.series ?? null).toBeNull();
    expect((await as(ana).get(`/api/projects/${plain.data.id}/budget`)).data.lines).toHaveLength(0);
  });

  it('Vorlage: Budgetpositionen ohne Beträge', async () => {
    const tpl = await as(ana).post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Vorlage Fest', template: true });
    expect((await as(ana).get(`/api/projects/${tpl.data.id}/budget`)).data.lines[0].planCents).toBe(250000);
    const used = await as(ana).post(`/api/projects/${tpl.data.id}/duplicate`, { opId: op(), name: 'Herbstfest' });
    expect((await as(ana).get(`/api/projects/${used.data.id}/budget`)).data.lines[0]).toMatchObject({ title: 'Bühne', planCents: 0 });
  });
});
