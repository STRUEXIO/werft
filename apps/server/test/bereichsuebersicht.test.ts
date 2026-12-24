import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Audit 0.36 F01: Die Übersicht folgt der Bereichsleiste. Zahlen, Termine, Angeheftetes und Aktivität beziehen sich auf
 * den gewählten Bereich (samt Unterbereichen); „alle“ zeigt das ganze Projekt. Rechte gelten unverändert zusätzlich.
 */
dbDescribe('Übersicht je Bereich', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let pid: string;
  const area = {} as { programm: string; orga: string; vortrag: string };
  const as = (u: User) => client(app, u.cookie);
  const today = new Date().toISOString().slice(0, 10);
  const add = (d: string, n: number) => {
    const x = new Date(`${d}T12:00:00Z`);
    x.setUTCDate(x.getUTCDate() + n);
    return x.toISOString().slice(0, 10);
  };
  const overview = async (u: User, a?: string) => (await as(u).get(`/api/projects/${pid}/overview?today=${today}${a ? `&area=${a}` : ''}`)).data;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Werkstatt' })).data.id;
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['overview', 'docs'] } });
    area.programm = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Programm' })).data.id;
    area.orga = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Organisation' })).data.id;
    area.vortrag = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Vorträge', parentId: area.programm })).data.id;
    const mk = async (name: string, areaId: string | null, titles: [string, number][]) => {
      const l = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name, areaId })).data;
      for (const [title, due] of titles) {
        const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title, listId: l.id })).data;
        await as(ana).patch(`/api/tasks/${t.id}`, { opId: op(), expectedVersion: t.version, patch: { dueDate: add(today, due) } });
        if (title.startsWith('!')) await as(ana).put(`/api/tasks/${t.id}/pin`, { opId: op(), on: true });
      }
    };
    await mk('Programmpunkte', area.programm, [['!Referierende bestätigen', 3]]);
    await mk('Vortragsliste', area.vortrag, [['Folien sammeln', -2]]);
    await mk('Raum', area.orga, [['Raum reservieren', 5], ['Technik prüfen', -1]]);
    await mk('Allgemeines', null, [['Nachbereiten', 9]]);
    await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Ablauf Programm', areaId: area.programm }).then(async (r) => {
      await as(ana).put(`/api/projects/${pid}/pins`, { opId: op(), kind: 'page', targetId: r.data.id, on: true });
    });
  });

  it('ganzes Projekt: alle Zahlen', async () => {
    const o = await overview(ana);
    expect(o.open).toBe(5);
    expect(o.overdue).toBe(2);
    expect(o.items.map((x: { title: string }) => x.title)).toEqual(['Ablauf Programm']);
    expect((await overview(ana, 'alle')).open).toBe(5);
  });

  it('0.199.0: nur diese Ebene (`<id>!`) ohne Unterbereiche', async () => {
    const o = await overview(ana, `${area.programm}!`);
    expect(o.open).toBe(1);
    expect(o.overdue).toBe(0);
    expect(o.upcoming.map((x: { title: string }) => x.title)).toEqual(['!Referierende bestätigen']);
    expect((await overview(ana, `${area.vortrag}!`)).open).toBe(1);
    expect((await overview(ana, '00000000-0000-0000-0000-000000000000!')).open).toBe(0);
  });

  it('Bereich samt Unterbereichen: Zahlen, Termine, Angeheftetes', async () => {
    const o = await overview(ana, area.programm);
    expect(o.open).toBe(2);
    expect(o.overdue).toBe(1);
    expect(o.overdueTasks.map((x: { title: string }) => x.title)).toEqual(['Folien sammeln']);
    expect(o.upcoming.map((x: { title: string }) => x.title)).toEqual(['!Referierende bestätigen']);
    expect(o.pinned.map((x: { title: string }) => x.title)).toEqual(['!Referierende bestätigen']);
    expect(o.items.map((x: { title: string }) => x.title)).toEqual(['Ablauf Programm']);
    const orga = await overview(ana, area.orga);
    expect(orga).toMatchObject({ open: 2, overdue: 1, pinned: [], items: [] });
    expect(orga.upcoming.map((x: { title: string }) => x.title)).toEqual(['Raum reservieren']);
    const allg = await overview(ana, 'allgemein');
    expect(allg.open).toBe(1);
    expect(allg.upcoming.map((x: { title: string }) => x.title)).toEqual(['Nachbereiten']);
    // unbekannter Bereich: nichts (kein Rückfall aufs ganze Projekt)
    expect((await overview(ana, '00000000-0000-0000-0000-000000000000')).open).toBe(0);
  });

  it('Aktivität je Bereich: nur Inhalte des Bereichs', async () => {
    const titles = async (a?: string) =>
      ((await as(ana).get(`/api/projects/${pid}/activity?limit=100${a ? `&area=${a}` : ''}`)).data.items as { meta: { title?: string; action?: string } }[]).map((x) => x.meta.title ?? x.meta.action);
    const orga = await titles(area.orga);
    expect(orga).toContain('Raum reservieren');
    expect(orga).not.toContain('Folien sammeln');
    expect(await titles(area.programm)).toContain('Folien sammeln');
    expect(await titles(area.programm)).not.toContain('Raum reservieren');
    const all = await titles();
    expect(all).toContain('Folien sammeln');
    expect(all).toContain('Raum reservieren');
  });

  it('Rechte gelten zusätzlich: verborgener Bereich bleibt leer', async () => {
    const a = (await as(ana).get(`/api/projects/${pid}/areas`)).data.items.find((x: { id: string }) => x.id === area.orga);
    await as(ana).patch(`/api/areas/${area.orga}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    expect((await overview(ben, area.orga)).open).toBe(0);
    expect((await overview(ben)).open).toBe(3);
    expect((await overview(ana, area.orga)).open).toBe(2);
  });
});
