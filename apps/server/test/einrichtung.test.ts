import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Step = { kind: string; key: string; label: string; done: boolean };

/**
 * ADR 0121 (Nachprüfung 0.111, Paket C): Einrichtung eines Vorlagenprojekts als gezielte nächste Schritte. Stichtage,
 * Rollen, Formular-Entwürfe und pausierte Regeln der Vorlage; Erledigtes ist erledigt. Nur die Leitung sieht die Schritte.
 */
dbDescribe('Einrichtung aus Vorlagen', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  const as = (u: User) => client(app, u.cookie);
  const steps = async (u: User, pid: string) => ((await as(u).get(`/api/projects/${pid}/plan`)).data.setup ?? null) as Step[] | null;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
  });

  it('T50: Formular veröffentlichen und Regel einschalten sind Schritte – erledigt, sobald getan', async () => {
    const pid = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T50/install`, { opId: op(), name: 'Service', anchors: {}, roles: {}, modules: ['formular'] })).data.id;
    let s = (await steps(ana, pid))!;
    expect(s.filter((x) => x.kind === 'form')).toEqual([expect.objectContaining({ label: 'Service-Anfrage', done: false })]);
    expect(s.filter((x) => x.kind === 'rule')).toEqual([expect.objectContaining({ label: 'Anliegen als Aufgabe anlegen', done: false })]);
    const form = (await as(ana).get(`/api/projects/${pid}/forms`)).data.items[0];
    expect((await as(ana).patch(`/api/forms/${form.id}`, { opId: op(), expectedVersion: form.version, patch: { state: 'open' } })).status).toBe(200);
    s = (await steps(ana, pid))!;
    expect(s.find((x) => x.kind === 'form')!.done).toBe(true);
    // Mitglied: Plan ja, Einrichtungsschritte (Formular-/Regelnamen) nein
    await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: ben.id });
    expect(await steps(ben, pid)).toBeNull();
  });

  it('T08: Stichtage und Rollen – benannt und nach dem Eintragen erledigt', async () => {
    const pid = (await as(ana).post(`/api/workspaces/${ws}/blueprints/T08/install`, { opId: op(), name: 'Messe', anchors: {}, roles: {}, modules: [] })).data.id;
    let s = (await steps(ana, pid))!;
    expect(s.filter((x) => x.kind === 'anchor').map((x) => `${x.label}:${x.done}`)).toEqual(['Messebeginn:false', 'Messeende:false']);
    expect(s.filter((x) => x.kind === 'role').every((x) => !x.done)).toBe(true);
    const plan = (await as(ana).get(`/api/projects/${pid}/plan`)).data;
    await as(ana).put(`/api/projects/${pid}/anchors/messebeginn`, { opId: op(), expectedVersion: plan.version, date: '2027-03-17' });
    s = (await steps(ana, pid))!;
    expect(s.find((x) => x.key === 'messebeginn')!.done).toBe(true);
    expect(s.find((x) => x.key === 'messeende')!.done).toBe(false);
  });
});
