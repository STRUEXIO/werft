import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

type User = { cookie: string; id: string };

/**
 * 0.131 (Review 0.130.2, R01–R06): Export, derivation and cross-project shifting comply with the actual scope
 * of protection; no lost time, no silent status or field changes.
 */
dbDescribe('Check 0.130.2 – Residual cases', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let ws: string;
  let ana: User; // Manager
  let ben: User; // Member without team area
  let cem: User; // Selection ‘Only assigned operations’
  let pid: string;
  let dst: string;
  let area: string;
  const as = (u: User) => client(app, u.cookie);
  const version = async (p: string) => (await as(ana).get(`/api/projects/${p}`)).data.version as number;
  const snap = async (p: string) => (await as(ana).get(`/api/projects/${p}/snapshot`)).data;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let admin: string;
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
    ana = await inviteNewUser(app, admin, ws, 'ana@werft.test');
    ben = await inviteNewUser(app, admin, ws, 'ben@werft.test');
    cem = await inviteNewUser(app, admin, ws, 'cem@werft.test');
    pid = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Verwaltung' })).data.id;
    dst = (await as(ana).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Ziel' })).data.id;
    for (const p of [pid, dst]) for (const u of [ben, cem]) await as(ana).post(`/api/projects/${p}/members`, { opId: op(), userId: u.id });
    await as(ana).patch(`/api/projects/${pid}`, { opId: op(), expectedVersion: await version(pid), patch: { tools: ['docs', 'files', 'intake', 'time'] } });
    const a = (await as(ana).post(`/api/projects/${pid}/areas`, { opId: op(), name: 'Personal' })).data;
    await as(ana).patch(`/api/areas/${a.id}`, { opId: op(), expectedVersion: a.version, patch: { visibility: 'team' } });
    area = a.id;
  });

  it('R01: Export of a general note does not reveal a file from the confidential area', async () => {
    const folder = (await as(ana).post(`/api/projects/${pid}/folders`, { opId: op(), name: 'Personal', areaId: area })).data.id;
    const up = await app.request(`/api/projects/${pid}/files?opId=${op()}&folder=${folder}`, {
      method: 'POST',
      headers: { cookie: ana.cookie, origin: 'http://localhost:3999', 'content-type': 'text/plain', 'x-file-name': encodeURIComponent('Vertrauliche-Personalplanung.txt'), 'x-werft-upload': '1' },
      body: 'geheim',
    });
    const fileId = ((await up.json()) as { file: { id: string } }).file.id;
    const page = (await as(ana).post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Allgemein' })).data.id;
    const rt = await import('../src/modules/docs/richtext.js');
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    const json = { type: 'doc', content: [{ type: 'werftEmbed', attrs: { kind: 'file', ref: fileId, filter: 'open' } }] };
    await db.update(schema.docContent).set({ state: Buffer.from(rt.jsonToState(json)) }).where(eq(schema.docContent.pageId, page));
    expect((await as(ben).get(`/api/projects/${pid}/embeds/file/${fileId}`)).status).toBe(404);
    for (const format of ['md', 'html', 'docx'] as const) {
      const r = await app.request(`/api/pages/${page}/export?format=${format}`, { headers: { cookie: ben.cookie } });
      expect(r.status).toBe(200);
      const body = format === 'docx' ? Buffer.from(await r.arrayBuffer()).toString('latin1') : await r.text();
      expect(body).not.toContain('Vertrauliche');
      if (format === 'md') expect(body).toContain('Eingebetteter Inhalt (Datei)');
    }
    const lead = await (await app.request(`/api/pages/${page}/export?format=md`, { headers: { cookie: ana.cookie } })).text();
    expect(lead).toContain('Vertrauliche-Personalplanung.txt');
  });

  it('R02: Move Preview of a Hidden Task = Unknown Identifier (404, No Title)', async () => {
    const list = (await as(ana).post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Personalliste', areaId: area })).data.id;
    const secret = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Kündigung Kim vorbereiten', listId: list })).data.id;
    const dstList = (await snap(dst)).lists[0].id;
    const body = (taskIds: string[]) => ({ opId: op(), taskIds, targetProjectId: dst, targetListId: dstList, dryRun: true });
    const hidden = await as(ben).post(`/api/projects/${pid}/tasks/transfer`, body([secret]));
    const unknown = await as(ben).post(`/api/projects/${pid}/tasks/transfer`, body([randomUUID()]));
    expect(hidden.status).toBe(404);
    expect(unknown.status).toBe(404);
    expect(JSON.stringify(hidden.data)).not.toContain('Kündigung');
    expect(hidden.data.message).toBe(unknown.data.message);
  });

  it('R03: Task from a case-by-case protected operation does not become silently visible to excluded persons', async () => {
    const m = ((await snap(pid)).members as { userId: string; version: number }[]).find((x) => x.userId === cem.id)!;
    await as(ana).patch(`/api/projects/${pid}/members/${cem.id}`, { opId: op(), expectedVersion: m.version, patch: { profile: { access: 'edit', onlyAssigned: false, ownCreated: false, material: true, intake: 'assigned' } } });
    const item = randomUUID();
    await as(ana).post(`/api/projects/${pid}/intake`, { opId: op(), id: item, subject: 'Bewerbung Testperson', body: 'vertraulich' });
    expect((await as(cem).get(`/api/intake/${item}`)).status).toBe(404);
    const r = await as(ana).post(`/api/intake/${item}/tasks`, { opId: op(), title: 'Bewerbung Testperson vertraulich prüfen' });
    expect(r.status).toBe(409);
    expect(r.data.code).toBe('wider_audience');
    expect(r.data.current.people).toHaveLength(1);
    const titles = async (u: User) => ((await as(u).get(`/api/projects/${pid}/tasks?state=open`)).data.items as { title: string }[]).map((x) => x.title);
    expect(await titles(cem)).not.toContain('Bewerbung Testperson vertraulich prüfen');
    // List in the confidential area: no additional group of persons
    const listInArea = (await snap(pid)).lists.find((l: { areaId: string | null }) => l.areaId === area).id;
    expect((await as(ana).post(`/api/intake/${item}/tasks`, { opId: op(), title: 'Bewerbung Testperson vertraulich prüfen', listId: listInArea })).status).toBe(201);
    expect(await titles(cem)).not.toContain('Bewerbung Testperson vertraulich prüfen');
    // Conscious release is an action of its own
    expect((await as(ana).post(`/api/intake/${item}/tasks`, { opId: op(), title: 'Termin organisieren', again: true, allowWider: true })).status).toBe(201);
    expect(await titles(cem)).toContain('Termin organisieren');
  });

  it('R04: running timer ends up moving as a draft with task name; preview calls it', async () => {
    const t = (await as(ben).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Ordner sichten' })).data;
    expect((await as(ben).post(`/api/projects/${pid}/timer/start`, { opId: op(), taskId: t.id })).status).toBeLessThan(300);
    const { db, schema } = await import('../src/platform/db/index.js');
    const { eq } = await import('drizzle-orm');
    await db.update(schema.timeTimer).set({ startedAt: new Date(Date.now() - 60 * 60_000) }).where(eq(schema.timeTimer.userId, ben.id));
    const dstList = (await snap(dst)).lists[0].id;
    const pv = (await as(ana).post(`/api/projects/${pid}/tasks/transfer`, { opId: op(), taskIds: [t.id], targetProjectId: dst, targetListId: dstList, dryRun: true })).data;
    expect(pv.runningTimers).toEqual({ count: 1, people: [expect.any(String)] });
    const opId = op();
    const r = await as(ana).post(`/api/projects/${pid}/tasks/transfer`, { opId, taskIds: [t.id], targetProjectId: dst, targetListId: dstList, expectedPlan: pv.planKey });
    expect(r.status).toBe(200);
    expect((await as(ana).post(`/api/projects/${pid}/tasks/transfer`, { opId, taskIds: [t.id], targetProjectId: dst, targetListId: dstList, expectedPlan: pv.planKey })).data).toEqual(r.data);
    const time = (await as(ben).get(`/api/projects/${pid}/time?from=2000-01-01&to=2100-01-01`)).data;
    expect(time.timer ?? null).toBeNull();
    expect(time.entries).toEqual([expect.objectContaining({ state: 'draft', taskTitle: expect.stringMatching(/Ordner sichten \(verschoben\)$/) })]);
    expect(time.entries[0].minutes).toBeGreaterThanOrEqual(59);
  });

  it('R05: same column name, different meaning – no silent closure; preview shows the meaning', async () => {
    await as(ana).post(`/api/projects/${pid}/statuses`, { opId: op(), name: 'Prüfung', category: 'active' });
    await as(ana).post(`/api/projects/${dst}/statuses`, { opId: op(), name: 'Prüfung', category: 'done' });
    const st = (await snap(pid)).statuses.find((s: { name: string }) => s.name === 'Prüfung').id;
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Satzung prüfen', statusId: st })).data;
    const dstList = (await snap(dst)).lists[0].id;
    const pv = (await as(ana).post(`/api/projects/${pid}/tasks/transfer`, { opId: op(), taskIds: [t.id], targetProjectId: dst, targetListId: dstList, dryRun: true })).data;
    expect(pv.tasks[0].status).toMatchObject({ fromCategory: 'active' });
    expect(pv.tasks[0].status.toCategory).not.toBe('done');
    await as(ana).post(`/api/projects/${pid}/tasks/transfer`, { opId: op(), taskIds: [t.id], targetProjectId: dst, targetListId: dstList, expectedPlan: pv.planKey });
    expect((await as(ana).get(`/api/tasks/${t.id}`)).data.completedAt).toBeNull();
    // Conversely, it is done.
    const done = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Erledigtes' })).data;
    await as(ana).patch(`/api/tasks/${done.id}`, { opId: op(), expectedVersion: done.version, patch: { completed: true } });
    const pv2 = (await as(ana).post(`/api/projects/${pid}/tasks/transfer`, { opId: op(), taskIds: [done.id], targetProjectId: dst, targetListId: dstList, dryRun: true })).data;
    await as(ana).post(`/api/projects/${pid}/tasks/transfer`, { opId: op(), taskIds: [done.id], targetProjectId: dst, targetListId: dstList, expectedPlan: pv2.planKey });
    expect((await as(ana).get(`/api/tasks/${done.id}`)).data.completedAt).not.toBeNull();
  });

  it('R06: Field value without target option is previewed and lost only with confirmation; plan change detected', async () => {
    const mk = async (p: string, names: string[]) => (await as(ana).post(`/api/projects/${p}/fields`, { opId: op(), name: 'Prioritätsklasse', kind: 'select', options: names.map((name) => ({ id: name.toLowerCase(), name, color: 'gray' })) })).data;
    const src = await mk(pid, ['Dringend', 'Normal']);
    await mk(dst, ['Normal']);
    const t = (await as(ana).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Antrag stellen' })).data;
    const urgent = 'dringend';
    expect((await as(ana).patch(`/api/tasks/${t.id}/fields`, { opId: op(), set: { [src.id]: urgent } })).status).toBeLessThan(300);
    const dstList = (await snap(dst)).lists[0].id;
    const pv = (await as(ana).post(`/api/projects/${pid}/tasks/transfer`, { opId: op(), taskIds: [t.id], targetProjectId: dst, targetListId: dstList, dryRun: true })).data;
    expect(pv.fields.kept).toEqual([]);
    expect(pv.lostValues).toEqual([{ task: 'Antrag stellen', field: 'Prioritätsklasse', value: 'Dringend', reason: 'option' }]);
    const without = await as(ana).post(`/api/projects/${pid}/tasks/transfer`, { opId: op(), taskIds: [t.id], targetProjectId: dst, targetListId: dstList, expectedPlan: pv.planKey });
    expect(without.data.fieldErrors).toEqual({ allowLoss: ['bestätigen'] });
    // Between preview and execution, something changes → new preview needed
    await as(ana).post(`/api/tasks/${t.id}/comments`, { opId: op(), body: 'Noch ein Hinweis' });
    const changed = await as(ana).post(`/api/projects/${pid}/tasks/transfer`, { opId: op(), taskIds: [t.id], targetProjectId: dst, targetListId: dstList, expectedPlan: pv.planKey, allowLoss: true });
    expect(changed.status).toBe(409);
    expect(changed.data.code).toBe('plan_changed');
    const ok = await as(ana).post(`/api/projects/${pid}/tasks/transfer`, { opId: op(), taskIds: [t.id], targetProjectId: dst, targetListId: dstList, expectedPlan: changed.data.current.planKey, allowLoss: true });
    expect(ok.status).toBe(200);
  });
});
