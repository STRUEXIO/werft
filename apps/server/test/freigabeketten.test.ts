import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Freigabeverfahren (G10, ADR 0086) – Szenario F1: Kundenentwurf Fassung 1 redaktionell geprüft, Änderungen verlangt;
 * Fassung 2 bekommt einen neuen Lauf; Kundin nimmt namentlich ab; erst danach entsteht die Druckvorbereitung als
 * Folgearbeit. Dazu: parallele Entscheidungen in „alle“-Stufe erzeugen die Nachfolgestufe genau einmal; Vertretung mit
 * Grund; Einzel-Zurückziehen im Lauf gesperrt.
 */
dbDescribe('Freigabeverfahren', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let cem: User;
  let kim: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const upload = (name: string, body: string, same = false) =>
    Promise.resolve(
      app.request(`/api/projects/${pid}/files?opId=${op()}${same ? '&same=version' : ''}`, {
        method: 'POST',
        headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
        body,
      }),
    ).then(async (r) => (await r.json()).file as { id: string; versionNumber: number });
  const runs = async (kind: string, id: string, u: User = ana) => (await as(u).get(`/api/projects/${pid}/approval-runs?kind=${kind}&id=${id}`)).data.items;
  const decide = (u: User, id: string, decision: 'approved' | 'changes', comment?: string) => as(u).post(`/api/approvals/${id}/decide`, { opId: op(), decision, ...(comment ? { comment } : {}) });
  const pendingOf = (run: { steps: { approvals: { id: string; approverId: string; state: string }[] }[] }, u: User) => run.steps.flatMap((s) => s.approvals).find((a) => a.approverId === u.id && a.state === 'pending')!;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cem = await inviteNewUser(app, admin, ws, 'cem@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Kundenprojekt' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['files', 'approvals'] } });
    for (const u of [ben, cem]) await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: u.id });
    const inv = await as(ana).post(`/api/projects/${pid}/guests`, { opId: op(), email: 'kim@kunde.test', access: 'view', wholeProject: true });
    const acc = await client(app).post(`/api/invitations/${inv.data.acceptUrl.split('/').pop()}/accept`, { name: 'Kim Kundin', password: 'geheim-1234' });
    kim = { cookie: cookieFrom(acc.res), id: '' };
    kim.id = (await as(kim).get('/api/me')).data.user.id;
  });

  it('F1: Änderungen stoppen den Lauf; Fassung 2 = neuer Lauf; Kundin nimmt ab; erst dann Folgearbeit', async () => {
    const f1 = await upload('Kundenentwurf.txt', 'Fassung eins');
    const steps = [
      { name: 'Redaktion', mode: 'all', approverIds: [ben.id] },
      { name: 'Kundin', mode: 'any', approverIds: [kim.id] },
    ];
    const start = (id: string) => as(ana).post(`/api/projects/${pid}/approval-runs`, { opId: op(), id, kind: 'file', targetId: f1.id, steps, followUp: 'Druckvorbereitung' });
    const r1 = await start(randomUUID());
    expect(r1.status).toBe(201);
    expect(r1.data).toMatchObject({ state: 'running', versionNumber: 1, currentStep: 0, steps: [{ state: 'active' }, { state: 'waiting', approvals: [] }] });
    // zweiter Start auf demselben Inhalt: abgelehnt
    expect((await start(randomUUID())).status).toBe(422);
    // einzelne Anfrage im Lauf nicht einzeln zurückziehen
    const benReq = pendingOf(r1.data, ben);
    expect((await as(ana).post(`/api/approvals/${benReq.id}/withdraw`, { opId: op() })).status).toBe(422);
    expect((await decide(ben, benReq.id, 'changes', 'Logo zu klein')).status).toBe(200);
    let [run] = await runs('file', f1.id);
    expect(run).toMatchObject({ state: 'changes', steps: [{ state: 'changes' }, { state: 'stopped', approvals: [] }] });
    // Fassung 2: alter Lauf bleibt für Fassung 1, neuer Lauf nötig – nie still übertragen
    const f2 = await upload('Kundenentwurf.txt', 'Fassung zwei', true);
    expect(f2.versionNumber).toBe(2);
    [run] = await runs('file', f1.id);
    expect(run.changedSince).toBe(true);
    const r2 = await start(randomUUID());
    expect(r2.data.versionNumber).toBe(2);
    await decide(ben, pendingOf(r2.data, ben).id, 'approved');
    [run] = await runs('file', f1.id);
    expect(run).toMatchObject({ currentStep: 1, steps: [{ state: 'approved' }, { state: 'active' }] });
    expect(run.followTaskId).toBeNull();
    const kimReq = pendingOf(run, kim);
    expect(kimReq).toBeTruthy();
    expect((await as(kim).get('/api/notifications')).data.items.some((n: { kind: string; fileId: string }) => n.kind === 'approval' && n.fileId === f1.id)).toBe(true);
    // Doppelklick: zweite Entscheidung derselben Anfrage = verständlicher Konflikt, kein zweiter Abschluss
    const [a1, a2] = await Promise.all([decide(kim, kimReq.id, 'approved'), decide(kim, kimReq.id, 'approved')]);
    expect([a1.status, a2.status].sort()).toEqual([200, 422]);
    [run] = await runs('file', f1.id);
    expect(run.state).toBe('approved');
    expect(run.followTaskId).toBeTruthy();
    const links = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${run.followTaskId}`)).data.items as { kind: string; id: string; relation: string }[];
    expect(links).toContainEqual(expect.objectContaining({ kind: 'file', id: f1.id, relation: 'origin' }));
  });

  it('„alle“-Stufe: parallele Entscheidungen erzeugen die Nachfolgestufe genau einmal; „eine genügt“ zieht den Rest zurück', async () => {
    const t = (await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Pressetext' })).data;
    const r = await as(ben).post(`/api/projects/${pid}/approval-runs`, {
      opId: op(),
      id: randomUUID(),
      kind: 'task',
      targetId: t.id,
      steps: [
        { name: 'Fachlich', mode: 'all', approverIds: [ana.id, cem.id] },
        { name: 'Leitung', mode: 'any', approverIds: [ana.id, kim.id] },
      ],
    });
    expect(r.status).toBe(201);
    await Promise.all([decide(ana, pendingOf(r.data, ana).id, 'approved'), decide(cem, pendingOf(r.data, cem).id, 'approved')]);
    let [run] = await runs('task', t.id);
    expect(run.currentStep).toBe(1);
    expect(run.steps[1].approvals.filter((a: { state: string }) => a.state === 'pending')).toHaveLength(2);
    await decide(kim, pendingOf(run, kim).id, 'approved');
    [run] = await runs('task', t.id);
    expect(run.state).toBe('approved');
    expect(run.steps[1].approvals.find((a: { approverId: string }) => a.approverId === ana.id)).toMatchObject({ state: 'withdrawn', comment: expect.stringContaining('eine Abnahme genügt') });
  });

  it('Vertretung mit Grund (nur Start/Leitung); Linkgäste und Fremde nie; Zurückziehen des Laufs', async () => {
    const t = (await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Flyer' })).data;
    const r = (await as(ben).post(`/api/projects/${pid}/approval-runs`, { opId: op(), id: randomUUID(), kind: 'task', targetId: t.id, steps: [{ name: 'Prüfung', mode: 'all', approverIds: [cem.id] }] })).data;
    const req = pendingOf(r, cem);
    expect((await as(cem).post(`/api/projects/${pid}/approval-runs/${r.id}/substitute`, { opId: op(), approvalId: req.id, userId: ana.id, reason: 'Urlaub' })).status).toBe(403);
    expect((await as(ana).post(`/api/projects/${pid}/approval-runs/${r.id}/substitute`, { opId: op(), approvalId: req.id, userId: 'gibt-es-nicht', reason: 'Urlaub' })).status).toBe(422);
    const s = await as(ana).post(`/api/projects/${pid}/approval-runs/${r.id}/substitute`, { opId: op(), approvalId: req.id, userId: ana.id, reason: 'Cem im Urlaub' });
    expect(s.status).toBe(200);
    expect(s.data.steps[0].approvals.find((a: { approverId: string }) => a.approverId === cem.id)).toMatchObject({ state: 'withdrawn', comment: 'Vertretung: Cem im Urlaub' });
    expect(pendingOf(s.data, ana)).toBeTruthy();
    // Cem kann nicht mehr entscheiden
    expect((await decide(cem, req.id, 'approved')).status).toBe(422);
    const act = JSON.stringify((await as(ana).get(`/api/projects/${pid}/activity`)).data);
    expect(act).toContain('cem → ana: Cem im Urlaub');
    const w = await as(ben).post(`/api/projects/${pid}/approval-runs/${r.id}/withdraw`, { opId: op() });
    expect(w.data).toMatchObject({ state: 'withdrawn', steps: [{ state: 'stopped' }] });
    expect(pendingOf(w.data, ana)).toBeUndefined();
  });
});
