import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };
type Item = { id: string; subject: string; assigneeId: string | null };

/**
 * ADR 0113 (check 0.111 F02): Access profile "Events: only assigned to me". Two selection members, two cases:
 * each person sees only his case - list, counter, detail, messages, links, hints, history. Redirected withdraws
 * the old access. The line sees both.
 */
dbDescribe('Receipt: only assigned operations', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ana: User; // Manager
  let ben: User; // Selection, only assigned
  let cem: User; // Selection, only assigned
  let dora: User; // Member without profile
  let pid: string;
  let fallA: string;
  let fallB: string;
  const as = (u: User) => client(app, u.cookie);
  const items = async (u: User) => ((await as(u).get(`/api/projects/${pid}/intake?state=`)).data.items as Item[]).map((x) => x.subject).sort();
  const profile = { access: 'edit', onlyAssigned: false, ownCreated: false, material: true, intake: 'assigned' };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const { cookie: admin, workspaceId: ws } = await setupInstance(app);
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cem = await inviteNewUser(app, admin, ws, 'cem@werft.test');
    dora = await inviteNewUser(app, admin, ws, 'dora@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Recruiting' })).data.id;
    const p = (await as(ana).get(`/api/projects/${pid}`)).data;
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: p.version, patch: { tools: ['intake', 'overview'] } });
    for (const u of [ben, cem, dora]) await as(ana).post(`/api/projects/${pid}/members`, { opId: op(), userId: u.id });
    for (const u of [ben, cem]) {
      const m = ((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members as { userId: string; version: number }[]).find((x) => x.userId === u.id)!;
      expect((await as(ana).patch(`/api/projects/${pid}/members/${u.id}`, { opId: op(), expectedVersion: m.version, patch: { profile } })).status).toBe(200);
    }
    fallA = randomUUID();
    fallB = randomUUID();
    await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id: fallA, subject: 'Bewerbung Lea Lang', body: 'Lebenslauf anbei', senderEmail: 'lea@bewerbung.test' });
    await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id: fallB, subject: 'Bewerbung Max Moor', body: 'Anschreiben', senderEmail: 'max@bewerbung.test' });
    await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id: randomUUID(), subject: 'Initiativbewerbung Ute' });
    for (const [id, u] of [[fallA, ben], [fallB, cem]] as const) {
      const d = (await as(ana).get(`/api/intake/${id}`)).data;
      expect((await as(ana).patch(`/api/intake/${id}`, { opId: op(), expectedVersion: d.item.version, patch: { assigneeId: u.id } })).status).toBe(200);
    }
  });

  it('each person sees only their case; leadership and member without profile see all', async () => {
    expect(await items(ben)).toEqual(['Bewerbung Lea Lang']);
    expect(await items(cem)).toEqual(['Bewerbung Max Moor']);
    expect(await items(ana)).toHaveLength(3);
    expect(await items(dora)).toHaveLength(3);
    // Detail, messages, status changes of foreign cases: unknown
    expect((await as(ben).get(`/api/intake/${fallB}`)).status).toBe(404);
    expect((await as(ben).post(`/api/intake/${fallB}/messages`, { opId: op(), id: randomUUID(), direction: 'internal', body: 'x' })).status).toBe(404);
    expect((await as(ben).patch(`/api/intake/${fallB}`, { opId: op(), expectedVersion: 1, patch: { state: 'closed' } })).status).toBe(404);
    expect((await as(ben).post(`/api/intake/${fallB}/tasks`, { opId: op(), title: 'x' })).status).toBe(404);
    // own case: fully processable
    expect((await as(ben).get(`/api/intake/${fallA}`)).data.messages[0].body).toBe('Lebenslauf anbei');
    expect((await as(ben).post(`/api/intake/${fallA}/messages`, { opId: op(), id: randomUUID(), direction: 'internal', body: 'Gespräch anbieten' })).status).toBe(201);
    // Counters: only own
    const counts = (await as(ben).get(`/api/projects/${pid}/intake?state=`)).data.counts as Record<string, number>;
    expect(Object.values(counts).reduce((a, b) => a + b, 0)).toBe(1);
  });

  it('Notes, history and links do not reveal foreign cases; explanation calls the profile', async () => {
    const notes = JSON.stringify((await as(ben).get('/api/notifications')).data);
    expect(notes).toContain('Lea Lang');
    expect(notes).not.toContain('Max Moor');
    const act = JSON.stringify((await as(ben).get(`/api/projects/${pid}/activity`)).data);
    expect(act).not.toContain('Max Moor');
    expect(act).not.toContain('Ute');
    // Task from Case B (Cem) – Ben sees the task, but not the process as an occasion
    // R03 (0.131): without explicit confirmation no silent visualization for Ben
    expect((await as(cem).post(`/api/intake/${fallB}/tasks`, { opId: op(), title: 'Termin mit Bewerber' })).data.code).toBe('wider_audience');
    const t = (await as(cem).post(`/api/intake/${fallB}/tasks`, { opId: op(), title: 'Termin mit Bewerber', allowWider: true })).data;
    const links = JSON.stringify((await as(ben).get(`/api/projects/${pid}/links?kind=task&id=${t.id}`)).data);
    expect(links).not.toContain('Max Moor');
    expect((await as(ben).put(`/api/projects/${pid}/links`, { opId: op(), from: { kind: 'intake', id: fallB }, to: { kind: 'task', id: t.id }, on: false })).status).toBe(404);
    const why = (await as(ben).get(`/api/projects/${pid}/members/${ben.id}/access`)).data;
    expect(JSON.stringify(why)).toContain('nur Vorgänge, die dieser Person zugewiesen sind');
    const me = ((await as(ana).get(`/api/projects/${pid}/snapshot`)).data.members as { userId: string; profile?: { intake?: string } }[]).find((x) => x.userId === ben.id)!;
    expect(me.profile?.intake).toBe('assigned');
  });

  it('Redirecting withdraws old access – even old hints; even the captured belongs to oneself', async () => {
    const d = (await as(ben).get(`/api/intake/${fallA}`)).data;
    const r = await as(ben).patch(`/api/intake/${fallA}`, { opId: op(), expectedVersion: d.item.version, patch: { assigneeId: cem.id } });
    expect(r.status).toBe(200);
    expect(await items(ben)).toEqual([]);
    expect((await as(ben).get(`/api/intake/${fallA}`)).status).toBe(404);
    expect(JSON.stringify((await as(ben).get('/api/notifications')).data)).not.toContain('Lea Lang');
    expect(await items(cem)).toEqual(['Bewerbung Lea Lang', 'Bewerbung Max Moor']);
    const own = randomUUID();
    await as(ben).post(`/api/projects/${pid}/intake`, { opId: op(), id: own, subject: 'Anruf Bewerberin Ida' });
    expect(await items(ben)).toEqual(['Anruf Bewerberin Ida']);
    expect((await as(ben).get(`/api/intake/${own}`)).data.item.assigneeId).toBe(ben.id);
  });
});
