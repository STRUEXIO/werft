import { beforeAll, expect, it } from 'vitest';
import { addDays, todayIn } from '@werft/domain';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** ADR 0338: repeatable modules – added once per run, each with its own label and key date */
dbDescribe('Repeatable building blocks', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, ws: string, pid: string;
  let ana: { cookie: string; id: string };
  const c = () => client(app, ana.cookie);
  const read = async () => (await c().get(`/api/projects/${pid}/plan/manage`)).data;
  const titles = async () => ((await c().get(`/api/projects/${pid}/tasks?state=open`)).data.items as { title: string; dueDate: string | null }[]);
  const today = todayIn('Europe/Berlin');

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const setup = await setupInstance(app);
    ws = setup.workspaceId;
    ana = await inviteNewUser(app, setup.cookie, ws, 'serie@werft.test');
  });

  it('not selectable at creation; after that, as often as desired with designation and own deadline', async () => {
    const anchors = { drehbeginn: addDays(today, 60), abgabe: addDays(today, 200) };
    expect((await c().post(`/api/workspaces/${ws}/blueprints/T86/install`, { opId: op(), name: 'Serie', anchors, roles: {}, modules: ['weitere-folge'] })).status).toBe(422);
    pid = (await c().post(`/api/workspaces/${ws}/blueprints/T86/install`, { opId: op(), name: 'Serie', anchors, roles: {}, modules: [] })).data.id;

    const mod = (await read()).modules.find((m: { key: string }) => m.key === 'weitere-folge');
    expect(mod.content.repeatable).toBe(true);
    expect(mod.anchors.map((a: { key: string }) => a.key)).toContain('folgenabgabe');

    for (const [n, days] of [[2, 100], [3, 120]] as const) {
      const r = await c().post(`/api/projects/${pid}/plan/modules/weitere-folge/apply`, { opId: op(), expectedVersion: (await read()).plan.version, label: `Folge ${n}`, anchorDates: { folgenabgabe: addDays(today, days) } });
      expect(r.status, JSON.stringify(r.data)).toBe(200);
    }
    const plan = await read();
    const m = plan.modules.find((x: { key: string }) => x.key === 'weitere-folge');
    expect(m).toMatchObject({ installed: true, runs: 2 });
    const abgaben = plan.plan.anchors.filter((a: { name: string }) => a.name.startsWith('Abgabe · Folge'));
    expect(abgaben.map((a: { name: string; date: string }) => [a.name, a.date])).toEqual([
      ['Abgabe · Folge 2', addDays(today, 100)],
      ['Abgabe · Folge 3', addDays(today, 120)],
    ]);
    const tasks = await titles();
    expect(tasks.find((t) => t.title === 'Folge ausliefern · Folge 2')?.dueDate).toBe(addDays(today, 100));
    expect(tasks.find((t) => t.title === 'Folge ausliefern · Folge 3')?.dueDate).toBe(addDays(today, 120));
    expect(tasks.find((t) => t.title === 'Rohschnitt erstellen · Folge 3')?.dueDate).toBe(addDays(today, 106));
  });

  it('Date only for own dates of the building block; non-repeatable building blocks remain unique', async () => {
    const bad = await c().post(`/api/projects/${pid}/plan/modules/weitere-folge/apply`, { opId: op(), expectedVersion: (await read()).plan.version, label: 'Folge 4', anchorDates: { abgabe: addDays(today, 10) } });
    expect(bad.status).toBe(422);
    const once = (await c().post(`/api/workspaces/${ws}/blueprints/T02/install`, { opId: op(), name: 'Kunde', anchors: {}, roles: {}, modules: ['abschluss'] })).data.id;
    const v = (await c().get(`/api/projects/${once}/plan/manage`)).data.plan.version;
    expect((await c().post(`/api/projects/${once}/plan/modules/abschluss/apply`, { opId: op(), expectedVersion: v })).status).toBe(422);
  });
});
