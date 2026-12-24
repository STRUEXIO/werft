import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * 0.145 (ADR 0147): Dateien in ein anderes Projekt verschieben – Fassungen, Rückmeldungen und Markierungen gehen mit;
 * Abnahme und Beleg blockieren; Verknüpfungen, Anheftungen und Freigabelinks nur mit Bestätigung; gleicher Name wird
 * nie still zur Fassung; Leserkreis wie bei Seiten.
 */
dbDescribe('Dateien verschieben', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let ben: User;
  let src: string;
  let dst: string;
  const as = (u: User) => client(app, u.cookie);
  const upload = async (pid: string, name: string, body: string, qs = '') => {
    const r = await app.request(`/api/projects/${pid}/files?opId=${op()}${qs}`, {
      method: 'POST',
      headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent(name), 'x-werft-upload': '1' },
      body,
    });
    const data = await r.json();
    expect(r.status).toBeLessThan(300);
    return data.file as { id: string };
  };
  const project = async (name: string, tools: string[]) => {
    const pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name })).data.id as string;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools } });
    return pid;
  };
  const move = (body: Record<string, unknown>) => as(ana).post(`/api/projects/${src}/files/transfer`, { opId: op(), targetProjectId: dst, ...body });
  const names = async (pid: string) => ((await as(ana).get(`/api/projects/${pid}/files`)).data.files as { name: string }[]).map((f) => f.name).sort();

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    src = await project('Quelle', ['files', 'budget']);
    dst = await project('Ziel', ['files']);
    await as(ana).post(`/api/projects/${src}/members`, { opId: op(), userId: ben.id });
  });

  it('Fassungen und Rückmeldungen gehen mit; Verluste nur mit Bestätigung; Name im Ziel frei; Wiederholung gleich', async () => {
    const f = await upload(src, 'Plan.txt', 'eins');
    await upload(src, 'Plan.txt', 'zwei', '&same=version');
    await as(ben).post(`/api/files/${f.id}/comments`, { opId: op(), id: randomUUID(), body: 'Hier fehlt die Bühne', anchor: { x: 0.2, y: 0.3 } });
    const task = (await as(ana).post(`/api/projects/${src}/tasks`, { opId: op(), title: 'Plan prüfen' })).data.id as string;
    expect((await as(ana).put(`/api/files/${f.id}/links`, { opId: op(), taskId: task, on: true })).status).toBe(200);
    await as(ana).put(`/api/projects/${src}/pins`, { opId: op(), kind: 'file', targetId: f.id, on: true });
    const token = (await as(ana).post(`/api/projects/${src}/shares`, { opId: op(), kind: 'file', targetId: f.id })).data.url.split('/').pop();
    await upload(dst, 'Plan.txt', 'anderer Plan');

    const pv = (await move({ fileIds: [f.id], dryRun: true })).data;
    expect(pv.files).toEqual([{ id: f.id, name: 'Plan.txt', newName: 'Plan (2).txt', versions: 2, comments: 1 }]);
    expect(pv.carried).toEqual({ files: 1, versions: 2, comments: 1, marks: 1 });
    expect(pv.lost).toMatchObject({ taskLinks: 1, pins: 1, shares: 1 });
    expect(pv).toMatchObject({ confirmLoss: true, wider: false, blocked: [] });
    expect((await move({ fileIds: [f.id], expectedPlan: pv.planKey })).status).toBe(422);
    expect(await names(src)).toEqual(['Plan.txt']);

    const opId = op();
    const ok = await as(ana).post(`/api/projects/${src}/files/transfer`, { opId, targetProjectId: dst, fileIds: [f.id], expectedPlan: pv.planKey, allowLoss: true });
    expect(ok.status).toBe(200);
    expect((await as(ana).post(`/api/projects/${src}/files/transfer`, { opId, targetProjectId: dst, fileIds: [f.id], expectedPlan: pv.planKey, allowLoss: true })).data).toEqual({ moved: 1 });
    expect(await names(src)).toEqual([]);
    expect(await names(dst)).toEqual(['Plan (2).txt', 'Plan.txt']);
    const moved = (await as(ana).get(`/api/files/${f.id}`)).data;
    expect(moved).toMatchObject({ name: 'Plan (2).txt', projectId: dst });
    expect((await as(ana).get(`/api/files/${f.id}/comments`)).data.items.length).toBe(1);
    expect((await as(ben).get(`/api/files/${f.id}`)).status).toBe(404);
    expect((await app.request(`/api/s/${token}`)).status).toBe(404);
  });

  it('Abnahme und Beleg blockieren; neuer Leserkreis verlangt Bestätigung; Ziel ohne Ablage abgelehnt', async () => {
    const a = await upload(src, 'Angebot.txt', 'x');
    expect((await as(ana).post(`/api/projects/${src}/approvals`, { opId: op(), id: randomUUID(), kind: 'file', targetId: a.id, approverId: ben.id })).status).toBe(201);
    const r = await upload(src, 'Quittung.txt', 'y');
    const line = (await as(ana).post(`/api/projects/${src}/budget/lines`, { opId: op(), id: randomUUID(), title: 'Material', planCents: 10000 })).data.id;
    expect((await as(ana).post(`/api/projects/${src}/budget/lines/${line}/expenses`, { opId: op(), id: randomUUID(), title: 'Kleber', amountCents: 500, date: '2026-10-05', receiptFileId: r.id })).status).toBe(201);
    const pv = (await move({ fileIds: [a.id, r.id], dryRun: true })).data;
    expect(pv.blocked.map((b: { name: string; reason: string }) => `${b.name}:${b.reason}`).sort()).toEqual(['Angebot.txt:approval', 'Quittung.txt:receipt']);
    expect((await move({ fileIds: [a.id, r.id], expectedPlan: pv.planKey, allowLoss: true })).status).toBe(422);

    // Ben ist nur im Ziel neu dabei
    const z2 = await project('Ziel mit Ben', ['files']);
    await as(ana).post(`/api/projects/${z2}/members`, { opId: op(), userId: ben.id });
    const solo = await project('Nur Ana', ['files']);
    const g = await upload(solo, 'Intern.txt', 'z');
    const pg = (await as(ana).post(`/api/projects/${solo}/files/transfer`, { opId: op(), targetProjectId: z2, fileIds: [g.id], dryRun: true })).data;
    expect(pg).toMatchObject({ wider: true, newReaders: 1, confirmLoss: false });
    expect((await as(ana).post(`/api/projects/${solo}/files/transfer`, { opId: op(), targetProjectId: z2, fileIds: [g.id], expectedPlan: pg.planKey })).status).toBe(422);
    expect((await as(ana).post(`/api/projects/${solo}/files/transfer`, { opId: op(), targetProjectId: z2, fileIds: [g.id], expectedPlan: pg.planKey, allowWider: true })).status).toBe(200);

    const ohne = await project('Ohne Ablage', ['docs']);
    expect((await as(ana).post(`/api/projects/${src}/files/transfer`, { opId: op(), targetProjectId: ohne, fileIds: [a.id], dryRun: true })).status).toBe(422);
    expect((await as(ben).post(`/api/projects/${src}/files/transfer`, { opId: op(), targetProjectId: dst, fileIds: [a.id], dryRun: true })).status).toBe(404);
  });
});
