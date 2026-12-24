import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string; name: string };

/**
 * Gesamtprüfung W6 (ADR 0088): Sichtregeln aller neuen Werkzeuge quer geprüft – für Leitung, Mitglied ohne Teambereich,
 * Mitglied mit Stufe „Ansehen“, namentlichen Gast und Linkgast. (1) Live-Abgleich (JS `seesEvent`) und Verlauf (SQL
 * `eventCondition`) liefern dieselbe Ereignismenge; (2) kein geheimer Text erscheint in Ereignissen, Lesewegen, Suche
 * oder Benachrichtigungen bei Personen, die ihn nicht sehen dürfen.
 */
dbDescribe('Gesamtprüfung W6: Sichtregeln quer über alle neuen Werkzeuge', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User; // Leitung
  let ben: User; // Mitglied (Bearbeiten), nicht im Teambereich
  let vera: User; // Mitglied, Stufe „Ansehen“
  let gast: User; // namentlicher Gast (Bearbeiten, ganzes Projekt)
  let link: User | null = null; // Linkgast
  let pid: string;
  let intern: string;
  const as = (u: User) => client(app, u.cookie);
  /** Geheimnisse je Kategorie: wer sie sehen darf */
  const S = {
    journal: 'GEHEIM-JOURNALOFFEN',
    journalTeam: 'GEHEIM-JOURNALTEAM',
    budget: 'GEHEIM-BUDGET',
    budgetTeam: 'GEHEIM-BUDGETTEAM',
    resource: 'GEHEIM-RESSOURCE',
    shiftOther: 'GEHEIM-SCHICHTANDERE',
    goalTeam: 'GEHEIM-ZIELTEAM',
    goal: 'GEHEIM-ZIEL',
    risk: 'GEHEIM-RISIKO',
    time: 'GEHEIM-ZEIT',
    contact: 'GEHEIM-KONTAKT',
    decisionTeam: 'GEHEIM-ENTSCHEIDUNGTEAM',
  };

  const join = async (email: string, name: string, access = 'edit') => {
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email, access, wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name, password: 'geheim-1234' });
    const g = { cookie: cookieFrom(acc.res), id: '', name };
    g.id = (await as(g).get('/api/me')).data.user.id;
    return g;
  };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = { ...(await inviteNewUser(app, admin, ws, 'ana@werft.test')), name: 'ana' };
    ben = { ...(await inviteNewUser(app, admin, ws, 'ben@werft.test')), name: 'ben' };
    vera = { ...(await inviteNewUser(app, admin, ws, 'vera@werft.test')), name: 'vera' };
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Prüfprojekt' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['events', 'people', 'budget', 'resources', 'goals', 'time', 'approvals', 'intake', 'journal'], sharing: 'members' } });
    for (const u of [ben, vera]) await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: u.id });
    const snap = (await as(ana).get(`/api/projects/${pid}/snapshot`)).data;
    const vv = (snap.members as { userId: string; version: number }[]).find((m) => m.userId === vera.id)!.version;
    expect((await as(ana).patch(`/api/projects/${pid}/members/${vera.id}`, { opId: op(), expectedVersion: vv, patch: { profile: { access: 'view', onlyAssigned: false, ownCreated: false, material: true } } })).status).toBe(200);
    const a = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Intern' })).data;
    await as(ana).patch(`/api/areas/${a.id}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    intern = a.id;
    gast = await join('gast@extern.test', 'Gerd Gast');
    const pl = await as(ana).post(`/api/projects/${pid}/project-links`, { opId: op(), access: 'edit' });
    if (pl.status < 300) {
      const joined = await client(app).post(`/api/pl/${(pl.data.url as string).split('/l/')[1]}/join`, { name: 'Lina Link' });
      if (joined.status < 300) {
        link = { cookie: cookieFrom(joined.res), id: '', name: 'Lina Link' };
        link.id = (await as(link).get('/api/me')).data.user.id;
      }
    }

    // Inhalte in allen Werkzeugen – offen und im Teambereich
    const ok = (r: { status: number; data: unknown }) => expect(r.status, JSON.stringify(r.data)).toBeLessThan(300);
    for (const [title, areaId] of [[S.journal, null], [S.journalTeam, intern]] as const) ok(await as(ana).post(`/api/projects/${pid}/journal`, { opId: op(), id: randomUUID(), title, kind: 'update', occurredOn: '2026-11-15', areaId, body: '', bodyDoc: null, attachmentIds: [] }));
    ok(await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: randomUUID(), title: S.budget, planCents: 1000 }));
    ok(await as(ana).post(`/api/projects/${pid}/budget/lines`, { opId: op(), id: randomUUID(), title: S.budgetTeam, planCents: 1000, areaId: intern }));
    const res = await as(ana).post(`/api/projects/${pid}/resources`, { opId: op(), id: randomUUID(), name: S.resource, kind: 'room' });
    ok(res);
    ok(await as(ana).post(`/api/projects/${pid}/bookings`, { opId: op(), id: randomUUID(), resourceId: res.data.id, when: { startDay: '2027-02-01', startTime: '09:00', endTime: '10:00' }, note: S.resource }));
    ok(await as(ana).post(`/api/projects/${pid}/shifts`, { opId: op(), id: randomUUID(), title: 'Mein Einsatz', userId: gast.id, when: { startDay: '2027-02-01', startTime: '09:00', endTime: '12:00' } }));
    ok(await as(ana).post(`/api/projects/${pid}/shifts`, { opId: op(), id: randomUUID(), title: S.shiftOther, userId: ben.id, when: { startDay: '2027-02-01', startTime: '13:00', endTime: '15:00' } }));
    ok(await as(ana).post(`/api/projects/${pid}/goals`, { opId: op(), id: randomUUID(), title: S.goal }));
    ok(await as(ana).post(`/api/projects/${pid}/goals`, { opId: op(), id: randomUUID(), title: S.goalTeam, areaId: intern }));
    ok(await as(ana).post(`/api/projects/${pid}/risks`, { opId: op(), id: randomUUID(), title: S.risk, probability: 2, severity: 2 }));
    ok(await as(ben).post(`/api/projects/${pid}/time`, { opId: op(), id: randomUUID(), day: '2026-10-01', minutes: 30, note: S.time }));
    ok(await as(ana).post(`/api/projects/${pid}/people`, { opId: op(), id: randomUUID(), name: S.contact }));
    ok(await as(ana).post(`/api/projects/${pid}/decisions`, { opId: op(), id: randomUUID(), question: S.decisionTeam, areaId: intern, responsibleId: ana.id, options: [{ id: 'a', label: 'Ja' }, { id: 'b', label: 'Nein' }] }));
  });

  /** wer welches Geheimnis sehen darf */
  const allowed = (u: User): Set<string> => {
    if (u === ana) return new Set(Object.values(S));
    const s = new Set<string>([S.journal]);
    if (u === ben) [S.budget, S.resource, S.shiftOther, S.goal, S.risk, S.time].forEach((x) => s.add(x));
    if (u === vera) [S.goal, S.risk].forEach((x) => s.add(x));
    return s;
  };
  const leaks = (u: User, text: string) => Object.values(S).filter((x) => text.includes(x) && !allowed(u).has(x));

  it('Live-Abgleich und Verlauf filtern dieselben Ereignisse', async () => {
    const { db, schema } = await import('../src/platform/db/index.js');
    const { and, eq } = await import('drizzle-orm');
    const { accessFor, eventCondition, seesEvent } = await import('../src/modules/access/service.js');
    const all = await db.select().from(schema.event).where(and(eq(schema.event.scopeType, 'project'), eq(schema.event.scopeId, pid)));
    for (const u of [ben, vera, gast, ...(link ? [link] : [])]) {
      const [m] = await db.select({ role: schema.projectMember.role }).from(schema.projectMember).where(and(eq(schema.projectMember.projectId, pid), eq(schema.projectMember.userId, u.id)));
      const access = await accessFor(db, pid, u.id, m!.role);
      const js = all.filter((e) => seesEvent(access, { scoped: e.scoped, areaId: e.areaId, taskId: e.taskId, type: e.type })).map((e) => e.seq).sort((x, y) => (x ?? 0) - (y ?? 0));
      const cond = eventCondition(access);
      const sqlRows = await db.select({ seq: schema.event.seq }).from(schema.event).where(and(eq(schema.event.scopeType, 'project'), eq(schema.event.scopeId, pid), cond));
      expect(sqlRows.map((r) => r.seq).sort((x, y) => (x ?? 0) - (y ?? 0)), `${u.name}: JS und SQL`).toEqual(js);
      const visible = JSON.stringify(all.filter((e) => js.includes(e.seq)));
      expect(leaks(u, visible), `${u.name}: Ereignisse`).toEqual([]);
    }
  });

  it('Lesewege, Verlauf, Suche und Hinweise zeigen nichts Fremdes', async () => {
    const paths = ['/journal', '/report', '/baselines', '/budget', '/resources?from=2027-01-01&to=2027-03-31', '/goals', '/time?from=2026-01-01&to=2026-12-31', '/people', '/decisions', '/activity', '/register?filter=open', '/snapshot', ''];
    for (const u of [ben, vera, gast, ...(link ? [link] : [])]) {
      let text = '';
      for (const p of paths) {
        const r = await as(u).get(`/api/projects/${pid}${p}`);
        text += JSON.stringify(r.data);
      }
      text += JSON.stringify((await as(u).get('/api/notifications')).data);
      for (const q of ['GEHEIM']) text += JSON.stringify((await as(u).get(`/api/search?q=${q}`)).data);
      expect(leaks(u, text), `${u.name}`).toEqual([]);
      // Gegenprobe: was erlaubt ist, kommt auch an (die Prüfung ist nicht leer)
      for (const x of allowed(u)) if (x !== S.shiftOther || u === ben) expect(text, `${u.name} sieht ${x}`).toContain(x);
    }
    expect(link, 'Linkgast geprüft').not.toBeNull();
    // Linkgäste: nie verbindlich (Freigabestufe), nie eingeteilt (Einsatz)
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Plakat' })).data;
    const run = await as(ana).post(`/api/projects/${pid}/approval-runs`, { opId: op(), id: randomUUID(), kind: 'task', targetId: t.id, steps: [{ name: 'Prüfung', mode: 'any', approverIds: [link!.id] }] });
    expect(run.status).toBe(422);
    expect(run.data.message).toMatch(/Projektlink/);
    expect((await as(ana).post(`/api/projects/${pid}/shifts`, { opId: op(), id: randomUUID(), title: 'x', userId: link!.id, when: { startDay: '2027-02-02', startTime: '09:00', endTime: '10:00' } })).status).toBe(422);
    // Gast sieht genau seinen Einsatz, sonst kein W6-Werkzeug mit Inhalten
    const g = (await as(gast).get(`/api/projects/${pid}/resources?from=2027-01-01&to=2027-03-31`)).data;
    expect(g.shifts.map((s: { title: string }) => s.title)).toEqual(['Mein Einsatz']);
    const tools = (await as(gast).get(`/api/projects/${pid}`)).data.tools as string[];
    for (const t of ['budget', 'people', 'goals', 'time', 'intake']) expect(tools, `Gast-Werkzeug ${t}`).not.toContain(t);
    if (link) {
      const lt = (await as(link).get(`/api/projects/${pid}`)).data.tools as string[] | undefined;
      for (const t of ['budget', 'people', 'goals', 'time', 'intake']) expect(lt ?? [], `Linkgast-Werkzeug ${t}`).not.toContain(t);
    }
  });

  it('K21 fremde Direkt-ID: Objekte eines anderen Projekts sind über dieses Projekt nie erreichbar (404/422)', async () => {
    const other = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Anderes' })).data;
    const o = (await as(ana).get(`/api/projects/${other.id}`)).data;
    await as(ana).patch(`/api/projects/${other.id}`, { opId: op(), expectedVersion: o.version, patch: { tools: ['budget', 'resources', 'goals', 'time', 'people'] } });
    const line = (await as(ana).post(`/api/projects/${other.id}/budget/lines`, { opId: op(), id: randomUUID(), title: 'fremd', planCents: 1 })).data;
    const res = (await as(ana).post(`/api/projects/${other.id}/resources`, { opId: op(), id: randomUUID(), name: 'fremd', kind: 'room' })).data;
    const goal = (await as(ana).post(`/api/projects/${other.id}/goals`, { opId: op(), id: randomUUID(), title: 'fremd' })).data;
    const risk = (await as(ana).post(`/api/projects/${other.id}/risks`, { opId: op(), id: randomUUID(), title: 'fremd', probability: 1, severity: 1 })).data;
    const time = (await as(ana).post(`/api/projects/${other.id}/time`, { opId: op(), id: randomUUID(), day: '2026-10-01', minutes: 5 })).data;
    const contact = (await as(ana).post(`/api/projects/${other.id}/people`, { opId: op(), id: randomUUID(), name: 'fremd' })).data.contact;
    const tries = [
      as(ana).patch(`/api/projects/${pid}/budget/lines/${line.id}`, { opId: op(), expectedVersion: 1, patch: { planCents: 2 } }),
      as(ana).post(`/api/projects/${pid}/budget/lines/${line.id}/expenses`, { opId: op(), id: randomUUID(), title: 'x', amountCents: 1, date: '2026-10-01' }),
      as(ana).patch(`/api/projects/${pid}/resources/${res.id}`, { opId: op(), expectedVersion: 1, patch: { name: 'x' } }),
      as(ana).post(`/api/projects/${pid}/bookings`, { opId: op(), id: randomUUID(), resourceId: res.id, when: { startDay: '2027-01-01', startTime: '09:00', endTime: '10:00' } }),
      as(ana).patch(`/api/projects/${pid}/goals/${goal.id}`, { opId: op(), expectedVersion: 1, patch: { title: 'x' } }),
      as(ana).post(`/api/projects/${pid}/risks/${risk.id}/review`, { opId: op(), expectedVersion: 1, probability: 1, severity: 1, state: 'open' }),
      as(ana).patch(`/api/projects/${pid}/time/${time.id}`, { opId: op(), expectedVersion: 1, patch: { minutes: 1 } }),
      as(ana).patch(`/api/projects/${pid}/people/${contact.id}`, { opId: op(), expectedVersion: 1, patch: { name: 'x' } }),
    ];
    for (const r of await Promise.all(tries)) expect([404, 422], JSON.stringify(r.data)).toContain(r.status);
    // Nichtmitglied: das fremde Projekt selbst ist unsichtbar
    for (const path of ['/budget', '/resources', '/goals', '/time', '/people']) expect((await as(ben).get(`/api/projects/${other.id}${path}`)).status).toBe(404);
  });
});
