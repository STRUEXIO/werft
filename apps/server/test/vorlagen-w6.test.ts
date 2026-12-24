import { beforeAll, expect, it } from 'vitest';
import { addDays, todayIn } from '@werft/domain';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Vorlagen mit W6-Werkzeugen (ADR 0087): neue Fassungen legen Budgetpositionen, Ressourcen, Ziele/Risiken und einen
 * Vorschlag für Freigabeverfahren an – nur Struktur, nichts wird gebucht oder gestartet. Ältere Projekte ergänzen per
 * Baustein; bestehende Inhalte bleiben unverändert.
 */
dbDescribe('Vorlagen mit Budget, Einsätzen, Zielen, Zeit und Freigabeverfahren', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  const as = (u: User) => client(app, u.cookie);
  const today = todayIn('Europe/Berlin');

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
  });

  it('T08 Fassung 4: Budget im internen Bereich, Transporter mit Puffer; Vorschau zählt mit', async () => {
    const plan = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T08/plan`, { anchors: {} })).data;
    expect(plan.counts).toMatchObject({ budget: 5, resources: 2 });
    const p = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T08/install`, { opId: op(), name: 'Messe', anchors: { messebeginn: addDays(today, 90), messeende: addDays(today, 92) }, roles: {}, modules: [] })).data;
    expect(p.tools).toEqual(expect.arrayContaining(['budget', 'resources']));
    const b = (await as(ana).get(`/api/projects/${p.id}/budget`)).data;
    expect(b.lines.map((l: { title: string }) => l.title)).toEqual(expect.arrayContaining(['Standfläche', 'Standbau', 'Reise und Unterkunft']));
    const areas = (await as(ana).get(`/api/projects/${p.id}/areas`)).data.items as { id: string; name: string }[];
    const intern = areas.find((a) => a.name === 'Intern')!.id;
    expect(b.lines.every((l: { areaId: string; planCents: number }) => l.areaId === intern && l.planCents === 0)).toBe(true);
    const r = (await as(ana).get(`/api/projects/${p.id}/resources`)).data;
    expect(r.resources.find((x: { name: string }) => x.name === 'Transporter')).toMatchObject({ kind: 'vehicle', bufferMinutes: 30 });
    expect(r.bookings).toEqual([]);
  });

  it('älteres Projekt (Fassung 3) ergänzt „Budget und Einsätze zuschalten“ – bestehende Inhalte bleiben', async () => {
    const p = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T08/install`, { opId: op(), name: 'Messe alt', anchors: {}, roles: {}, modules: [] })).data;
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    // Zustand eines Projekts aus Fassung 3 nachbilden: ohne die neuen Werkzeuge und Inhalte
    const [row] = await db.select().from(schema.project).where(eq(schema.project.id, p.id));
    // Legacy projects predate project-owned workpath/module snapshots.
    await db.update(schema.project).set({ settings: { ...row!.settings, planSteps: undefined, planModules: undefined, tools: ['overview', 'docs', 'files', 'events'], blueprint: { ...row!.settings!.blueprint!, contentVersion: 3 } } }).where(eq(schema.project.id, p.id));
    await db.delete(schema.budgetLine).where(eq(schema.budgetLine.projectId, p.id));
    await db.delete(schema.projectResource).where(eq(schema.projectResource.projectId, p.id));
    const tasksBefore = (await as(ana).get(`/api/projects/${p.id}/tasks?state=open`)).data.items.length;
    const plan = (await as(ana).get(`/api/projects/${p.id}/plan`)).data;
    expect(plan.modules.map((m: { key: string }) => m.key)).toContain('budget-einsaetze');
    expect((await as(ana).post(`/api/projects/${p.id}/modules/budget-einsaetze`, { opId: op() })).status).toBe(200);
    const after = (await as(ana).get(`/api/projects/${p.id}`)).data;
    expect(after.tools).toEqual(expect.arrayContaining(['budget', 'resources']));
    expect((await as(ana).get(`/api/projects/${p.id}/budget`)).data.lines).toHaveLength(4);
    expect((await as(ana).get(`/api/projects/${p.id}/tasks?state=open`)).data.items.length).toBe(tasksBefore);
  });

  it('T19 Fassung 2: Wirkungsziel und Risiken mit Erst-Einschätzung, verknüpft mit Aufgaben; Zeit zugeschaltet', async () => {
    const p = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T19/install`, { opId: op(), name: 'Förderung', anchors: {}, roles: {}, modules: [] })).data;
    expect(p.tools).toEqual(expect.arrayContaining(['budget', 'time', 'goals']));
    const g = (await as(ana).get(`/api/projects/${p.id}/goals`)).data;
    expect(g.goals).toHaveLength(1);
    expect(g.goals[0]).toMatchObject({ title: 'Wirkungsziel laut Antrag', state: 'open', unit: 'Personen' });
    expect(g.risks).toHaveLength(2);
    expect(g.risks.find((r: { title: string }) => r.title === 'Schlüsselperson fällt aus')).toMatchObject({ probability: 2, severity: 3, reviews: [{ note: 'Ersteinschätzung aus der Vorlage' }] });
    const links = (await as(ana).get(`/api/projects/${p.id}/links?kind=goal&id=${g.goals[0].id}`)).data.items as { kind: string; title: string }[];
    expect(links).toContainEqual(expect.objectContaining({ kind: 'task', title: 'Verwendungsnachweis erstellen' }));
    expect((await as(ana).get(`/api/projects/${p.id}/time`)).status).toBe(200);
  });

  it('T31 Fassung 4: Vorschlag für Freigabeverfahren mit Personen aus den Rollen – nichts startet', async () => {
    const p = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T31/install`, { opId: op(), name: 'Flyer', anchors: {}, roles: { gestaltung: ben.id }, modules: [] })).data;
    const full = (await as(ana).get(`/api/projects/${p.id}`)).data;
    expect(full.approvalPreset).toEqual([
      { name: 'Interne Prüfung', mode: 'all', approverIds: [ben.id] },
      { name: 'Kundin', mode: 'any', approverIds: [] },
    ]);
    const reg = (await as(ana).get(`/api/projects/${p.id}/register?filter=open`)).data;
    expect(reg.items).toEqual([]);
  });
});
