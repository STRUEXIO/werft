import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, cookieFrom, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * Approval procedure (G10, ADR 0086) – Scenario F1: Customer design version 1 editorially reviewed, changes
 * required; version 2 gets a new run; customer takes out by name; only after that is the print preparation as
 * follow-up work.
 */
dbDescribe('Approval procedure', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string;
  let ws: string;
  let ana: User;
  let ben: User;
  let cem: User;
  let kim: User;
  let pid: string;
  const as = (u: User) => client(app, u.cookie);
  const upload = (name: string, body: string, same = false, projectId = pid) =>
    Promise.resolve(
      app.request(`/api/projects/${projectId}/files?opId=${op()}${same ? '&same=version' : ''}`, {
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

  it('F1: Changes stop the run; version 2 = new run; customer decreases; only then follow-up work', async () => {
    const f1 = await upload('Kundenentwurf.txt', 'Fassung eins');
    const steps = [
      { name: 'Redaktion', mode: 'all', approverIds: [ben.id] },
      { name: 'Kundin', mode: 'any', approverIds: [kim.id] },
    ];
    const start = (id: string) => as(ana).post(`/api/projects/${pid}/approval-runs`, { opId: op(), id, kind: 'file', targetId: f1.id, steps, followUp: 'Druckvorbereitung' });
    const r1 = await start(randomUUID());
    expect(r1.status).toBe(201);
    expect(r1.data).toMatchObject({ state: 'running', versionNumber: 1, currentStep: 0, steps: [{ state: 'active' }, { state: 'waiting', approvals: [] }] });
    // second launch on the same content: rejected
    expect((await start(randomUUID())).status).toBe(422);
    // individual request not withdraw individually in the run
    const benReq = pendingOf(r1.data, ben);
    expect((await as(ana).post(`/api/approvals/${benReq.id}/withdraw`, { opId: op() })).status).toBe(422);
    expect((await decide(ben, benReq.id, 'changes', 'Logo zu klein')).status).toBe(200);
    let [run] = await runs('file', f1.id);
    expect(run).toMatchObject({ state: 'changes', steps: [{ state: 'changes' }, { state: 'stopped', approvals: [] }] });
    // Version 2: old run remains for version 1, new run necessary – never silently transmitted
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
    // Double click: second decision of the same request = understandable conflict, no second conclusion
    const [a1, a2] = await Promise.all([decide(kim, kimReq.id, 'approved'), decide(kim, kimReq.id, 'approved')]);
    expect([a1.status, a2.status].sort()).toEqual([200, 422]);
    [run] = await runs('file', f1.id);
    expect(run.state).toBe('approved');
    expect(run.followTaskId).toBeTruthy();
    const links = (await as(ana).get(`/api/projects/${pid}/links?kind=task&id=${run.followTaskId}`)).data.items as { kind: string; id: string; relation: string }[];
    expect(links).toContainEqual(expect.objectContaining({ kind: 'file', id: f1.id, relation: 'origin' }));
  });

  it('“all” stage: parallel decisions generate the succession stage exactly once; “one is enough” withdraws the rest', async () => {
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

  it('Representation with reason (only start/lead); link guests and strangers never; retreat of the run', async () => {
    const t = (await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Flyer' })).data;
    const r = (await as(ben).post(`/api/projects/${pid}/approval-runs`, { opId: op(), id: randomUUID(), kind: 'task', targetId: t.id, steps: [{ name: 'Prüfung', mode: 'all', approverIds: [cem.id] }] })).data;
    const req = pendingOf(r, cem);
    expect((await as(cem).post(`/api/projects/${pid}/approval-runs/${r.id}/substitute`, { opId: op(), approvalId: req.id, userId: ana.id, reason: 'Urlaub' })).status).toBe(403);
    expect((await as(ana).post(`/api/projects/${pid}/approval-runs/${r.id}/substitute`, { opId: op(), approvalId: req.id, userId: 'gibt-es-nicht', reason: 'Urlaub' })).status).toBe(422);
    const s = await as(ana).post(`/api/projects/${pid}/approval-runs/${r.id}/substitute`, { opId: op(), approvalId: req.id, userId: ana.id, reason: 'Cem im Urlaub' });
    expect(s.status).toBe(200);
    expect(s.data.steps[0].approvals.find((a: { approverId: string }) => a.approverId === cem.id)).toMatchObject({ state: 'withdrawn', comment: 'Vertretung: Cem im Urlaub' });
    expect(pendingOf(s.data, ana)).toBeTruthy();
    // Cem can no longer decide
    expect((await decide(cem, req.id, 'approved')).status).toBe(422);
    const act = JSON.stringify((await as(ana).get(`/api/projects/${pid}/activity`)).data);
    expect(act).toContain('cem → ana: Cem im Urlaub');
    const w = await as(ben).post(`/api/projects/${pid}/approval-runs/${r.id}/withdraw`, { opId: op() });
    expect(w.data).toMatchObject({ state: 'withdrawn', steps: [{ state: 'stopped' }] });
    expect(pendingOf(w.data, ana)).toBeUndefined();
  });

  it('predicts a blocked stage and ties each substitution to its own project in both exports', async () => {
    const sub = await inviteNewUser(app, admin, ws, 'sub@example.test');
    for (const variant of ['any', 'all', 'single']) {
      const mode = variant === 'single' ? 'any' : variant;
      const name = 'Review-' + variant;
      const id = (await as(ana).post('/api/workspaces/' + ws + '/projects', { opId: op(), name })).data.id;
      const root = '/api/projects/' + id;
      for (const u of [ben, cem, sub]) await as(ana).post(root + '/members', { opId: op(), userId: u.id });
      const file = await upload('Same.txt', 'QA', false, id);
      const run = (await as(ana).post(root + '/approval-runs', { opId: op(), id: randomUUID(), kind: 'file', targetId: file.id,
        steps: [{ name: 'Review', mode, approverIds: variant === 'single' ? [ben.id] : [ben.id, cem.id] }] })).data;
      const pending = pendingOf(run, ben);
      const path = root + '/members/' + ben.id;
      expect((await as(ana).get(path + '/removal')).data.approvals).toMatchObject([{ runId: run.id, blockedAfterRemoval: variant !== 'any' }]);
      expect((await as(ana).del(path, { opId: op() })).status).toBe(200);
      expect((await decide(ben, pending.id, 'approved')).status).toBe(404);
      const list = root + '/approval-runs?kind=file&id=' + file.id;
      expect((await as(ben).get(list)).status).toBe(404);
      expect((await as(ana).get(list)).data.items[0].blocked).toBe(variant !== 'any');
      const reason = 'Departure-' + variant;
      const result = await as(ana).post(root + '/approval-runs/' + run.id + '/substitute', { opId: op(), approvalId: pending.id, userId: sub.id, reason });
      expect(result.data.blocked).toBe(false);
      expect(pendingOf(result.data, sub)).toBeTruthy();
      expect((await decide(sub, pendingOf(result.data, sub).id, 'approved')).status).toBe(200);
      if (mode === 'all') {
        expect((await as(ana).get(list)).data.items[0].state).toBe('running');
        await decide(cem, pendingOf(result.data, cem).id, 'approved');
      }
      expect((await as(ana).get(list)).data.items[0].state).toBe('approved');
      const workspaceAudit = '/api/workspaces/' + ws + '/audit?group=approvals&projectId=' + id;
      expect((await as(ben).get(workspaceAudit)).status).toBe(403);
      expect(JSON.stringify((await client(app, admin).get(workspaceAudit)).data)).toContain(reason);
      for (const format of ['json', 'csv']) {
        const url = '/api/admin/audit/export?group=approvals&format=' + format + '&projectId=' + id;
        expect((await app.request(url, { headers: { cookie: ben.cookie } })).status).toBe(403);
        const data = await (await app.request(url, { headers: { cookie: admin } })).text();
        if (mode === 'all') expect(data).not.toContain('Departure-any');
        const line = data.split('\n').find(row => row.includes(reason) && row.includes('approval.run.substitute'));
        for (const value of [id, name, run.id]) expect(line).toContain(value);
      }
    }
  });

  it('retains the required vote count when a reviewer leaves before the next stage starts', async () => {
    const id = (await as(ana).post('/api/workspaces/' + ws + '/projects', { opId: op(), name: 'Later' })).data.id;
    const root = '/api/projects/' + id;
    const sub = await inviteNewUser(app, admin, ws, 'later@example.test');
    for (const u of [ben, cem, sub]) await as(ana).post(root + '/members', { opId: op(), userId: u.id });
    const file = await upload('Later.txt', 'QA', false, id);
    const run = (await as(ana).post(root + '/approval-runs', { opId: op(), id: randomUUID(), kind: 'file', targetId: file.id,
      steps: [{ name: 'Start', mode: 'any', approverIds: [sub.id] }, { name: 'Review', mode: 'all', approverIds: [ben.id, cem.id] }] })).data;
    const read = async () => (await as(ana).get(root + '/approval-runs?kind=file&id=' + file.id)).data.items[0];
    await as(ana).del(root + '/members/' + ben.id, { opId: op() });
    await decide(sub, pendingOf(run, sub).id, 'approved');
    const active = await read();
    expect(active).toMatchObject({ blocked: true, restartRequired: false });
    await decide(cem, pendingOf(active, cem).id, 'approved');
    expect(await read()).toMatchObject({ state: 'running', blocked: true });
    const missing = active.steps[1].approvals.find((a: { approverId: string | null }) => !a.approverId);
    const result = await as(ana).post(root + '/approval-runs/' + run.id + '/substitute', {
      opId: op(), approvalId: missing.id, userId: sub.id, reason: 'Departure before stage two',
    });
    expect(result.data.blocked).toBe(false);
    await decide(sub, pendingOf(result.data, sub).id, 'approved');
    expect((await read()).state).toBe('approved');
  });
  it('distinguishes missing legacy requests from replaceable reviewers and allows a fresh run', async () => {
    const { sql } = await import('../src/platform/db/index.js');
    for (const mode of ['all', 'any'] as const) {
      const file = await upload('Legacy-' + mode + '.txt', 'Review');
      const path = '/api/projects/' + pid + '/approval-runs';
      const start = () => as(ana).post(path, { opId: op(), id: randomUUID(), kind: 'file', targetId: file.id,
        steps: [{ name: 'Review', mode, approverIds: [ben.id, cem.id] }] });
      const first = (await start()).data;
      const read = async () => (await as(ana).get(path + '?kind=file&id=' + file.id)).data.items[0];
      const old = pendingOf(first, cem).id;
      await sql`delete from approval where id = ${pendingOf(first, ben).id}`;
      expect(await read()).toMatchObject({ blocked: mode === 'all', restartRequired: mode === 'all' });
      if (mode === 'any') {
        await sql`delete from approval where id = ${old}`;
        const panel = await as(ana).get('/api/projects/' + pid + '/approvals?kind=file&id=' + file.id);
        expect(panel.data).toMatchObject({ items: [], hasRun: true });
      }
      expect(await read()).toMatchObject({ state: 'running', blocked: true, restartRequired: true });
      expect((await start()).status).toBe(422);
      const stop = await as(ana).post(path + '/' + first.id + '/withdraw', { opId: op() });
      expect(stop.data.state).toBe('withdrawn');
      const next = (await start()).data;
      expect(next).toMatchObject({ blocked: false, restartRequired: false });
      expect((await decide(cem, old, 'approved')).status).toBe(mode === 'all' ? 422 : 404);
      await decide(ben, pendingOf(next, ben).id, 'approved');
      if (mode === 'all') {
        expect((await read()).state).toBe('running');
        await decide(cem, pendingOf(next, cem).id, 'approved');
      }
      expect(await read()).toMatchObject({ id: next.id, state: 'approved' });
    }
  });
});
