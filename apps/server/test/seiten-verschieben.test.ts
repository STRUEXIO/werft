import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import * as Y from 'yjs';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * ADR 0141 (Briefing Package F, Part 3): Move pages with subpages to another project. Preview = Plan, nothing
 * is quietly lost (references across the border, sharing links, homepage, knowledge maintenance), block
 * approvals, identity remains (IDs, comments, versions), rights in source and destination.
 */
dbDescribe('Move the page', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User;
  let adminCookie: string;
  const setupAdmin = async () => adminCookie;
  let ben: User;
  let src: string;
  let dst: string;
  const as = (u: User) => client(app, u.cookie);
  const page = async (pid: string, title: string, extra: Record<string, unknown> = {}) => (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title, ...extra })).data as { id: string; version: number };
  const tools = async (pid: string, list: string[]) => {
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: list } });
  };
  async function write(pid: string, pageId: string, content: import('@tiptap/core').JSONContent[]) {
    const rt = await import('../src/modules/docs/richtext.js');
    const service = await import('../src/modules/docs/service.js');
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const [c] = await db.select({ docId: schema.docContent.docId }).from(schema.docContent).where(eq(schema.docContent.pageId, pageId));
    const doc = new Y.Doc();
    Y.applyUpdate(doc, rt.jsonToState({ type: 'doc', content }));
    expect(await service.persistContent({ pageId, projectId: pid, workspaceId: ws }, c!.docId, doc, [ana.id])).toBe('ok');
  }
  const link = (id: string) => ({ type: 'werftPageLink', attrs: { pageId: id } });
  const titles = async (u: User, pid: string) => ((await as(u).get(`/api/projects/${pid}/pages`)).data.items as { title: string }[]).map((p) => p.title).sort();

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    adminCookie = admin;
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    src = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Altes Wiki' })).data.id;
    dst = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Neues Wiki' })).data.id;
    await tools(src, ['docs']);
    await tools(dst, ['docs']);
    await as(ana).post(`/api/projects/${src}/members`, { opId: op(), userId: ben.id });
  });

  it('Preview calls what goes along and what is lost; without confirmation nothing, outdated plan → new preview', async () => {
    const hand = await page(src, 'Handbuch');
    const anreise = await page(src, 'Anreise', { parentId: hand.id });
    const bleibt = await page(src, 'Kontakte');
    await write(src, hand.id, [{ type: 'paragraph', content: [{ type: 'text', text: 'Siehe ' }, link(anreise.id), { type: 'text', text: ' und ' }, link(bleibt.id)] }]);
    await write(src, bleibt.id, [{ type: 'paragraph', content: [link(hand.id)] }]);
    await as(ben).post(`/api/pages/${anreise.id}/comments`, { opId: op(), id: randomUUID(), body: 'Parkplatz?', quote: 'Anreise' });
    expect((await as(ana).get(`/api/pages/${anreise.id}/comments`)).data.items.length).toBe(1);
    await as(ana).put(`/api/projects/${src}/docs-home`, { opId: op(), pageId: hand.id });
    await as(ana).put(`/api/projects/${src}/pins`, { opId: op(), kind: 'page', targetId: hand.id, on: true });
    const token = (await as(ana).post(`/api/projects/${src}/shares`, { opId: op(), kind: 'page', targetId: hand.id })).data.url.split('/').pop();
    expect((await app.request(`/api/s/${token}`)).status).toBe(200);

    const pv = (await as(ana).post(`/api/pages/${hand.id}/transfer`, { opId: op(), targetProjectId: dst, dryRun: true })).data;
    expect(pv.pages.map((p: { title: string; depth: number }) => `${p.depth}:${p.title}`)).toEqual(['0:Handbuch', '1:Anreise']);
    expect(pv.carried).toMatchObject({ pages: 2, comments: 1 });
    expect(pv.lost).toMatchObject({ pageLinksOut: ['Kontakte'], pageLinksIn: 1, pins: 1, shares: 1 });
    expect(pv.home).toBe(true);
    expect(pv.blocked).toEqual([]);

    // without confirmation: 422; plan modified: 409 with new preview
    expect((await as(ana).post(`/api/pages/${hand.id}/transfer`, { opId: op(), targetProjectId: dst, expectedPlan: pv.planKey })).status).toBe(422);
    await page(src, 'Ankunft', { parentId: hand.id });
    const stale = await as(ana).post(`/api/pages/${hand.id}/transfer`, { opId: op(), targetProjectId: dst, expectedPlan: pv.planKey, allowLoss: true });
    expect(stale.status).toBe(409);
    expect(stale.data.current.pages.length).toBe(3);

    // Execution (repetition delivers the same)
    const opId = op();
    const ok = await as(ana).post(`/api/pages/${hand.id}/transfer`, { opId, targetProjectId: dst, expectedPlan: stale.data.current.planKey, allowLoss: true });
    expect(ok.status).toBe(200);
    expect(ok.data).toMatchObject({ moved: 3, rootId: hand.id });
    expect((await as(ana).post(`/api/pages/${hand.id}/transfer`, { opId, targetProjectId: dst, expectedPlan: stale.data.current.planKey, allowLoss: true })).data.moved).toBe(3);

    expect(await titles(ana, src)).toEqual(['Kontakte']);
    expect(await titles(ana, dst)).toEqual(['Ankunft', 'Anreise', 'Handbuch']);
    // Identity remains: same ID, comment migrates with, reference remains within the subtree (reference)
    expect((await as(ana).get(`/api/pages/${anreise.id}/comments`)).data.items.length).toBe(1);
    expect(((await as(ana).get(`/api/pages/${anreise.id}/backlinks`)).data.items as { title: string }[]).map((x) => x.title)).toEqual(['Handbuch']);
    expect((await as(ana).get(`/api/pages/${bleibt.id}/backlinks`)).data.items).toEqual([]);
    // Ben is only in the source member – the site is gone for him
    expect((await as(ben).get(`/api/pages/${hand.id}`)).status).toBe(404);
    // Sharing link terminated, home page of the source blank, attachment removed
    expect((await app.request(`/api/s/${token}`)).status).toBe(404);
    expect((await as(ana).get(`/api/projects/${src}/pages`)).data.home).toBeNull();
    expect(JSON.stringify((await as(ana).get(`/api/projects/${src}/pins`)).data)).not.toContain(hand.id);
  });

  it('Under a target page; block approvals; target without notes, same project and foreign targets are rejected', async () => {
    const ziel = await page(dst, 'Archiv');
    const a = await page(src, 'Protokolle');
    const b = await page(src, 'Abnahme-Seite', { parentId: a.id });
    expect((await as(ana).post(`/api/projects/${src}/approvals`, { opId: op(), id: randomUUID(), kind: 'page', targetId: b.id, approverId: ben.id })).status).toBe(201);
    const pv = (await as(ana).post(`/api/pages/${a.id}/transfer`, { opId: op(), targetProjectId: dst, targetParentId: ziel.id, dryRun: true })).data;
    expect(pv.blocked).toEqual([{ id: b.id, title: 'Abnahme-Seite', reason: 'approval' }]);
    expect((await as(ana).post(`/api/pages/${a.id}/transfer`, { opId: op(), targetProjectId: dst, targetParentId: ziel.id, expectedPlan: pv.planKey, allowLoss: true })).status).toBe(422);

    const c = await page(src, 'Notizen 2025');
    const ok = await as(ana).post(`/api/pages/${c.id}/transfer`, { opId: op(), targetProjectId: dst, targetParentId: ziel.id });
    expect(ok.status).toBe(200);
    expect((await as(ana).get(`/api/pages/${c.id}`)).data.page?.parentId ?? (await as(ana).get(`/api/pages/${c.id}`)).data.parentId).toBe(ziel.id);

    expect((await as(ana).post(`/api/pages/${a.id}/transfer`, { opId: op(), targetProjectId: src, dryRun: true })).status).toBe(422);
    const ohne = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Ohne Notizen' })).data.id;
    expect((await as(ana).post(`/api/pages/${a.id}/transfer`, { opId: op(), targetProjectId: ohne, dryRun: true })).status).toBe(422);
    // Ben is not a member of the target
    expect((await as(ben).post(`/api/pages/${a.id}/transfer`, { opId: op(), targetProjectId: dst, dryRun: true })).status).toBe(404);
  });

  it('N01: new readership even for general pages – confirm; not the same / narrower circle; membership after preview → new plan', async () => {
    const a2 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Quelle N01' })).data.id;
    const b2 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Ziel N01' })).data.id;
    await tools(a2, ['docs']);
    await tools(b2, ['docs']);
    await as(ana).post(`/api/projects/${b2}/members`, { opId: op(), userId: ben.id });
    const p1 = await page(a2, 'Allgemein');
    const pv = (await as(ana).post(`/api/pages/${p1.id}/transfer`, { opId: op(), targetProjectId: b2, dryRun: true })).data;
    expect(pv).toMatchObject({ wider: true, newReaders: 1, confirmLoss: false });
    expect(JSON.stringify(pv)).not.toContain(ben.id);
    expect((await as(ana).post(`/api/pages/${p1.id}/transfer`, { opId: op(), targetProjectId: b2, expectedPlan: pv.planKey })).status).toBe(422);
    expect((await as(ana).get(`/api/projects/${a2}/pages`)).data.items.length).toBe(1);
    expect((await as(ana).post(`/api/pages/${p1.id}/transfer`, { opId: op(), targetProjectId: b2, expectedPlan: pv.planKey, allowWider: true })).status).toBe(200);
    expect((await as(ben).get(`/api/pages/${p1.id}`)).status).toBe(200);

    // Closer goal: Team area without Ben
    const area = (await as(ana).post(`/api/projects/${b2}/areas`, { opId: op(), name: 'Leitung' })).data;
    await as(ana).patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } });
    const under = await page(b2, 'Intern', { areaId: area.id });
    const p2 = await page(a2, 'Vertraulich');
    expect((await as(ana).post(`/api/pages/${p2.id}/transfer`, { opId: op(), targetProjectId: b2, targetParentId: under.id, dryRun: true })).data).toMatchObject({ wider: false, newReaders: 0 });

    // The same circle: Ben is in both projects
    await as(ana).post(`/api/projects/${a2}/members`, { opId: op(), userId: ben.id });
    const p3 = await page(a2, 'Gemeinsam');
    expect((await as(ana).post(`/api/pages/${p3.id}/transfer`, { opId: op(), targetProjectId: b2, dryRun: true })).data).toMatchObject({ wider: false, newReaders: 0 });

    // Membership changes between preview and execution → 409 with new preview
    const kim = await inviteNewUser(app, (await setupAdmin()), ws, 'kim@werft.test');
    const p4 = await page(a2, 'Später');
    const old = (await as(ana).post(`/api/pages/${p4.id}/transfer`, { opId: op(), targetProjectId: b2, dryRun: true })).data;
    expect(old.newReaders).toBe(0);
    await as(ana).post(`/api/projects/${b2}/members`, { opId: op(), userId: kim.id });
    const stale = await as(ana).post(`/api/pages/${p4.id}/transfer`, { opId: op(), targetProjectId: b2, expectedPlan: old.planKey });
    expect(stale.status).toBe(409);
    expect(stale.data.current).toMatchObject({ wider: true, newReaders: 1 });
  });

  it('N02: each loss type individually requires confirmation; without consent, everything remains; page‭page remains in the subtree', async () => {
    const a3 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Quelle N02' })).data.id;
    const b3 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Ziel N02' })).data.id;
    await tools(a3, ['docs']);
    await tools(b3, ['docs']);
    const linkOn = (pid: string, a: { kind: string; id: string }, b: { kind: string; id: string }, on = true) => as(ana).put(`/api/projects/${pid}/links`, { opId: op(), from: a, to: b, on });
    const linked = async (pid: string, pageId: string) => JSON.stringify((await as(ana).get(`/api/projects/${pid}/links?kind=page&id=${pageId}`)).data);

    // Only one link with a task
    const anl = await page(a3, 'Anleitung');
    const task = (await as(ana).post(`/api/projects/${a3}/tasks`, { opId: op(), title: 'Aufbau' })).data;
    expect((await linkOn(a3, { kind: 'page', id: anl.id }, { kind: 'task', id: task.id })).status).toBe(200);
    let pv = (await as(ana).post(`/api/pages/${anl.id}/transfer`, { opId: op(), targetProjectId: b3, dryRun: true })).data;
    expect(pv.lost.relations).toBe(1);
    expect(pv.confirmLoss).toBe(true);
    expect((await as(ana).post(`/api/pages/${anl.id}/transfer`, { opId: op(), targetProjectId: b3, expectedPlan: pv.planKey })).status).toBe(422);
    expect(await linked(a3, anl.id)).toContain(task.id);

    // Only one attachment
    const pin = await page(a3, 'Angeheftet');
    await as(ana).put(`/api/projects/${a3}/pins`, { opId: op(), kind: 'page', targetId: pin.id, on: true });
    pv = (await as(ana).post(`/api/pages/${pin.id}/transfer`, { opId: op(), targetProjectId: b3, dryRun: true })).data;
    expect(pv).toMatchObject({ confirmLoss: true, lost: { pins: 1, relations: 0 } });
    expect((await as(ana).post(`/api/pages/${pin.id}/transfer`, { opId: op(), targetProjectId: b3, expectedPlan: pv.planKey })).status).toBe(422);

    // without any loss: no confirmation needed
    const frei = await page(a3, 'Frei');
    pv = (await as(ana).post(`/api/pages/${frei.id}/transfer`, { opId: op(), targetProjectId: b3, dryRun: true })).data;
    expect(pv.confirmLoss).toBe(false);

    // Page ↔ Page within the subtree: no loss, link remains in the target
    const kap = await page(a3, 'Kapitel');
    const sub = await page(a3, 'Abschnitt', { parentId: kap.id });
    expect((await linkOn(a3, { kind: 'page', id: kap.id }, { kind: 'page', id: sub.id })).status).toBe(200);
    pv = (await as(ana).post(`/api/pages/${kap.id}/transfer`, { opId: op(), targetProjectId: b3, dryRun: true })).data;
    expect(pv).toMatchObject({ confirmLoss: false, lost: { relations: 0 } });
    expect((await as(ana).post(`/api/pages/${kap.id}/transfer`, { opId: op(), targetProjectId: b3, expectedPlan: pv.planKey })).status).toBe(200);
    expect(await linked(b3, kap.id)).toContain(sub.id);
  });

  it('N01 also for tasks: general task in a project with other people requires confirmation', async () => {
    const a4 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Quelle Aufgaben' })).data.id;
    const b4 = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Ziel Aufgaben' })).data.id;
    await as(ana).post(`/api/projects/${b4}/members`, { opId: op(), userId: ben.id });
    const task = (await as(ana).post(`/api/projects/${a4}/tasks`, { opId: op(), title: 'Angebot prüfen' })).data;
    const list = (await as(ana).get(`/api/projects/${b4}/snapshot`)).data.lists[0].id;
    const body = { taskIds: [task.id], targetProjectId: b4, targetListId: list };
    const pv = (await as(ana).post(`/api/projects/${a4}/tasks/transfer`, { opId: op(), ...body, dryRun: true })).data;
    expect(pv).toMatchObject({ wider: true, newReaders: 1 });
    expect((await as(ana).post(`/api/projects/${a4}/tasks/transfer`, { opId: op(), ...body, expectedPlan: pv.planKey })).status).toBe(422);
    expect((await as(ana).post(`/api/projects/${a4}/tasks/transfer`, { opId: op(), ...body, expectedPlan: pv.planKey, allowWider: true })).status).toBe(200);
  });
});
