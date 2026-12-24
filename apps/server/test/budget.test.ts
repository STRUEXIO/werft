import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Budget & Kosten (W6/G08, ADR 0082): Plan → Zusage → Ist; Szenario B1 (Teilrechnung realisiert eine Zusage teilweise);
 * Beleg zählt nur einmal; Korrektur mit Grund im Verlauf; Gäste und fremde Bereiche sehen nichts.
 */
dbDescribe('Budget & Kosten', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let gast: User;
  let pid: string;
  let intern: string;
  let lineId: string;
  const as = (u: User) => client(app, u.cookie);
  const upload = (name: string, body: string) =>
    Promise.resolve(
      app.request(`/api/projects/${pid}/files?opId=${op()}`, {
        method: 'POST',
        headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
        body,
      }),
    ).then(async (r) => (await r.json()).file as { id: string });
  const overview = async (u: User = ana) => (await as(u).get(`/api/projects/${pid}/budget`)).data;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const area = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Orga intern' })).data;
    await as(ana).patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    intern = area.id;
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'helfer@extern.test', access: 'edit', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Hugo Helfer', password: 'geheim-1234' });
    gast = { cookie: cookieFrom(acc.res), id: '' };
    gast.id = (await as(gast).get('/api/me')).data.user.id;
  });

  it('B1: Budget 1000, Zusage 600, Teilrechnung 200 → offen 400, Ist 200, verfügbar 400', async () => {
    const l = await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: randomUUID(), title: 'Standbau', category: 'Messe', planCents: 100000, responsibleId: ben.id });
    expect(l.status).toBe(201);
    lineId = l.data.id;
    expect((await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: randomUUID(), title: 'x', planCents: 1, responsibleId: gast.id })).status).toBe(422);
    const angebot = await upload('Angebot Messebau.txt', 'Angebot');
    const c = await as(ana).post(`/api/projects/${pid}/budget/lines/${lineId}/commitments`, { opId: op(), id: randomUUID(), title: 'Auftrag Messebau', vendor: 'Messebau Nord', amountCents: 60000, date: '2027-01-15', fileId: angebot.id });
    expect(c.status).toBe(201);
    const commitmentId = c.data.commitments[0].id;
    const beleg = await upload('Rechnung 1.txt', 'Teilrechnung');
    const e = await as(ana).post(`/api/projects/${pid}/budget/lines/${lineId}/expenses`, { opId: op(), id: randomUUID(), title: 'Teilrechnung Messebau', amountCents: 20000, date: '2027-02-01', receiptFileId: beleg.id, commitmentId });
    expect(e.status).toBe(201);
    expect(e.data.similar).toEqual([]);
    const o = await overview();
    expect(o).toMatchObject({ currency: 'EUR', basis: 'gross' });
    expect(o.lines[0].sums).toEqual({ planCents: 100000, committedCents: 60000, openCommittedCents: 40000, actualCents: 20000, availableCents: 40000 });
    expect(o.lines[0].commitments[0]).toMatchObject({ realizedCents: 20000, openCents: 40000, fileName: 'Angebot Messebau.txt' });
    expect(o.lines[0].expenses[0]).toMatchObject({ receiptName: 'Rechnung 1.txt' });
    expect(o.totals.availableCents).toBe(40000);
    // derselbe Beleg zählt nur einmal
    const twice = await as(ana).post(`/api/projects/${pid}/budget/lines/${lineId}/expenses`, { opId: op(), id: randomUUID(), title: 'nochmal', amountCents: 20000, date: '2027-02-01', receiptFileId: beleg.id });
    expect(twice.status).toBe(422);
    // gleicher Betrag am gleichen Tag ohne Beleg: angelegt, aber Hinweis
    const sim = await as(ana).post(`/api/projects/${pid}/budget/lines/${lineId}/expenses`, { opId: op(), id: randomUUID(), title: 'Fracht', amountCents: 20000, date: '2027-02-01' });
    expect(sim.status).toBe(201);
    expect(sim.data.similar.map((x: { title: string }) => x.title)).toEqual(['Teilrechnung Messebau']);
    // Storno: offene Zusage fällt weg, Ist bleibt
    const cm = sim.data.line.commitments[0];
    const st = await as(ana).patch(`/api/projects/${pid}/budget/commitments/${cm.id}`, { opId: op(), expectedVersion: cm.version, patch: { cancelled: true }, reason: 'Rest entfällt' });
    expect(st.data.sums).toMatchObject({ committedCents: 0, openCommittedCents: 0, actualCents: 40000, availableCents: 60000 });
    // Positionen mit Buchungen lassen sich nicht löschen
    expect((await as(ana).del(`/api/projects/${pid}/budget/lines/${lineId}`, { opId: op() })).status).toBe(422);
  });

  it('Korrektur nur mit Grund; Verlauf hält alt → neu fest', async () => {
    const e = (await overview()).lines[0].expenses.find((x: { title: string }) => x.title === 'Fracht');
    expect((await as(ana).patch(`/api/projects/${pid}/budget/expenses/${e.id}`, { opId: op(), expectedVersion: e.version, patch: { amountCents: 18000 } })).status).toBe(400);
    const r = await as(ana).patch(`/api/projects/${pid}/budget/expenses/${e.id}`, { opId: op(), expectedVersion: e.version, patch: { amountCents: 18000 }, reason: 'Gutschrift Spedition' });
    expect(r.status).toBe(200);
    expect(r.data.sums.actualCents).toBe(38000);
    const act = JSON.stringify((await as(ana).get(`/api/projects/${pid}/activity`)).data);
    expect(act).toContain('budget-expense-corrected');
    expect(act).toContain('Gutschrift Spedition');
    expect(act).toMatch(/200,00\s€ → 180,00\s€/);
  });

  it('Gäste nie; Mitglied nur sichtbare Bereiche; Verlauf ohne Kosten für Gäste; Einstellung nur Leitung', async () => {
    expect((await as(gast).get(`/api/projects/${pid}/budget`)).status).toBe(403);
    expect((await as(gast).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: randomUUID(), title: 'x', planCents: 1 })).status).toBe(403);
    expect(JSON.stringify((await as(gast).get(`/api/projects/${pid}/activity`)).data)).not.toContain('budget');
    const hidden = await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: randomUUID(), title: 'Teamessen intern', planCents: 5000, areaId: intern });
    expect(hidden.status).toBe(201);
    const forBen = await overview(ben);
    expect(forBen.lines.map((l: { title: string }) => l.title)).toEqual(['Standbau']);
    expect((await as(ben).patch(`/api/projects/${pid}/budget/lines/${hidden.data.id}`, { opId: op(), expectedVersion: 1, patch: { planCents: 1 } })).status).toBe(404);
    expect(JSON.stringify((await as(ben).get(`/api/projects/${pid}/activity`)).data)).not.toContain('Teamessen');
    expect((await as(ben).put(`/api/projects/${pid}/budget/settings`, { opId: op(), basis: 'net' })).status).toBe(403);
    expect((await as(ana).put(`/api/projects/${pid}/budget/settings`, { opId: op(), basis: 'net' })).status).toBe(200);
    expect((await overview(ben)).basis).toBe('net');
    // leere Position löschen geht
    expect((await as(ana).del(`/api/projects/${pid}/budget/lines/${hidden.data.id}`, { opId: op() })).status).toBe(200);
  });
});
