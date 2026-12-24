import { addDays, todayIn } from '@werft/domain';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';
import { CATALOG } from '../src/modules/blueprints/catalog.js';

/**
 * ADR 0105: jede mitgelieferte Vorlage lässt sich anlegen – mit allen Stichtagen und allen wählbaren Bausteinen.
 * Prüft je Vorlage: Vorschau = Ergebnis (Aufgaben, Notizen, Termine), Startseite zugeschaltet, Angeheftetes da,
 * Formulare nur als Entwurf, Regeln nur pausiert, keine Personen außer der anlegenden.
 */
dbDescribe('Vorlagenkatalog: jede Vorlage anlegen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: { cookie: string; id: string };
  const as = () => client(app, ana.cookie);

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
  });

  it.each(CATALOG.map((b) => [b.key, b.name] as const))('%s %s', async (key) => {
    const bp = CATALOG.find((b) => b.key === key)!;
    const anchors = Object.fromEntries(bp.anchors.map((a, i) => [a.key, addDays(todayIn(process.env.TZ || 'Europe/Berlin'), 400 + i * 3)]));
    const modules = bp.modules.filter((m) => !m.onlyFor && !m.repeatable).map((m) => m.key);
    const plan = (await as().post(`/api/workspaces/${ws}/blueprints/${key}/plan`, { anchors, modules })).data;
    const r = await as().post(`/api/workspaces/${ws}/blueprints/${key}/install`, { opId: op(), name: `${key} Test`, anchors, roles: {}, modules });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const pid = r.data.id as string;
    const snap = (await as().get(`/api/projects/${pid}/snapshot`)).data;
    if (bp.home !== 'tasks') expect(snap.project.tools).toContain(bp.home);
    // F03: Werkzeuge = Grundpaket + gewählte Bausteine (dieselbe Auflösung in Vorschau und Installation)
    expect(snap.project.tools).toEqual(plan.tools);
    for (const m of bp.modules.filter((x) => modules.includes(x.key))) for (const tool of m.tools) expect(snap.project.tools, `${key}/${m.key}`).toContain(tool);
    expect((await as().get(`/api/projects/${pid}/plan`)).data.missingTools).toEqual([]);
    expect(snap.members.map((m: { userId: string }) => m.userId)).toEqual([ana.id]);
    const tasks = (await as().get(`/api/projects/${pid}/tasks?state=open`)).data.items as { parentId: string | null }[];
    expect(tasks.filter((t) => !t.parentId)).toHaveLength(plan.counts.tasks);
    if (plan.counts.pages) expect((await as().get(`/api/projects/${pid}/pages`)).data.items).toHaveLength(plan.counts.pages);
    if (plan.counts.events) expect((await as().get(`/api/projects/${pid}/events`)).data.items).toHaveLength(plan.counts.events);
    if (plan.counts.forms) expect(((await as().get(`/api/projects/${pid}/forms`)).data.items as { state: string }[]).every((f) => f.state === 'draft')).toBe(true);
    if (plan.counts.rules) expect(((await as().get(`/api/projects/${pid}/automations`)).data.items as { state: string }[]).every((x) => x.state === 'paused')).toBe(true);
    // alle Fristen mit gesetzten Stichtagen liegen in der Zukunft → nichts „ohne Datum, weil vergangen“
    expect(plan.past).toEqual([]);
  });

  // F03: jeder Baustein einzeln – seine Werkzeuge sind nach der Installation erreichbar
  const single = CATALOG.flatMap((b) => b.modules.filter((m) => !m.onlyFor && m.tools.length).map((m) => [b.key, m.key] as const));
  it.each(single)('%s + Baustein %s einzeln', async (key, mod) => {
    const bp = CATALOG.find((b) => b.key === key)!;
    const r = await as().post(`/api/workspaces/${ws}/blueprints/${key}/install`, { opId: op(), name: `${key} ${mod}`, anchors: {}, roles: {}, modules: [mod] });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    const tools = (await as().get(`/api/projects/${r.data.id}/snapshot`)).data.project.tools as string[];
    for (const tool of [...bp.tools, ...bp.modules.find((m) => m.key === mod)!.tools]) expect(tools).toContain(tool);
  });
});
