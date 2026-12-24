import { beforeAll, expect, it } from 'vitest';
import { addDays, todayIn } from '@werft/domain';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Templates with W6 tools (ADR 0087): new versions create budget positions, resources, goals/risks and a
 * proposal for approval procedures – only structure, nothing is booked or started. Older projects are
 * supplemented by module; existing content remains unchanged.
 */
dbDescribe('Templates with budget, assignments, goals, time and approval procedures', () => {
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

  it('T08 version 4: Budget in the internal area, van with buffer; preview counts with', async () => {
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

  it('older project (version 3) supplements “Cast on budget and assignments” – existing content remains', async () => {
    const p = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T08/install`, { opId: op(), name: 'Messe alt', anchors: {}, roles: {}, modules: [] })).data;
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    // Re-create the status of a project from version 3: without the new tools and content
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

  it('T19 version 2: Impact objective and risks with initial assessment, linked to tasks; time switched on', async () => {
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

  it('T31 version 4: Proposal for approval procedures with people from the roles – nothing starts', async () => {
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
