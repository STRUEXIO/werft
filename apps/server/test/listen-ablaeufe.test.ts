import { randomUUID } from 'node:crypto';
import { beforeAll, beforeEach, expect, it } from 'vitest';
import { client, dbDescribe, inviteNewUser, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Own list processes and independent financial statements', () => {
  let app: Awaited<ReturnType<typeof makeApp>>, api: ReturnType<typeof client>, ws: string, pid: string, admin: string;
  const snapshot = async () => (await api.get(`/api/projects/${pid}/snapshot`)).data;
  const create = async (listId?: string) => (await api.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Planen', listId })).data;
  const update = async (task: any, patch: object) => api.patch(`/api/tasks/${task.id}`, { opId: op(), expectedVersion: task.version, patch });
  beforeAll(async () => {
    await resetDatabase(); app = await makeApp();
    const setup = await setupInstance(app); ws = setup.workspaceId; admin = setup.cookie;
    const user = await inviteNewUser(app, setup.cookie, ws, 'listen@werft.test');
    api = client(app, user.cookie);
  });
  beforeEach(async () => { pid = (await api.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Planung' })).data.id; });

  it('enables starter tools and respects the completion rule choice', async () => {
    for (const moveCompleted of [true, false]) {
      const created = await api.post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Starter', starter: { moveCompleted } });
      expect(created.status).toBe(201);
      expect(created.data.tools).toEqual(['docs', 'files']);
      const rules = await api.get(`/api/projects/${created.data.id}/automations`);
      expect(rules.data.items).toHaveLength(moveCompleted ? 1 : 0);
    }
  });

  it('Tick off without automation gets the column; reopening as well', async () => {
    const task = await create();
    const done = await update(task, { completed: true });
    expect(done.status).toBe(200);
    expect(done.data.statusId).toBe(task.statusId);
    expect(done.data.completedAt).not.toBeNull();
    const reopened = await update(done.data, { completed: false });
    expect(reopened.data).toMatchObject({ statusId: task.statusId, completedAt: null });
  });

  it('No mandatory status; at most one completed marking, even for occupied columns', async () => {
    const snap = await snapshot();
    const done = snap.statuses.find((s: any) => s.category === 'done');
    const active = snap.statuses.find((s: any) => s.category === 'active');
    const patch = (s: any, category: string) => api.patch(`/api/statuses/${s.id}`, { opId: op(), expectedVersion: s.version, patch: { category } });
    expect((await patch(active, 'done')).status).toBe(422);
    const task = (await api.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Fertig', statusId: done.id })).data;
    expect((await patch(done, 'active')).status).toBe(200);
    const open = snap.statuses.find((s: any) => s.category === 'open');
    expect((await patch(open, 'active')).status).toBe(200);
    expect((await api.get(`/api/tasks/${task.id}`)).data.completedAt).toBe(task.completedAt);
    const next = await create();
    expect(next.id).toBeTruthy();
    expect((await update(next, { completed: true })).data.completedAt).not.toBeNull();
  });

  it('Separate copies columns and task salaries, foreign list columns are rejected', async () => {
    const snap = await snapshot(), first = snap.lists[0];
    const second = (await api.post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Wochenplan' })).data;
    const task = await create(second.id);
    const own = await api.put(`/api/lists/${second.id}/workflow`, { opId: op(), expectedVersion: second.version, own: true });
    expect(own.status).toBe(200); expect(own.data.ownWorkflow).toBe(true);
    const columns = (await snapshot()).statuses.filter((s: any) => s.listId === second.id);
    expect(columns).toHaveLength(snap.statuses.length);
    const moved = (await api.get(`/api/tasks/${task.id}`)).data;
    expect(columns.some((s: any) => s.id === moved.statusId)).toBe(true);
    expect(moved.completedAt).toBeNull();
    expect((await api.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Falsch', listId: first.id, statusId: columns[0].id })).status).toBe(422);
    expect((await update(moved, { statusId: snap.statuses[0].id })).status).toBe(422);
  });

  it('Fields are limited to lists; an unused field is not rewritable', async () => {
    const first = (await snapshot()).lists[0];
    const second = (await api.post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Tag' })).data;
    const field = (await api.post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Woche', kind: 'text', listIds: [first.id] })).data;
    expect(field.listIds).toEqual([first.id]);
    const own = await create(first.id), other = await create(second.id);
    expect((await api.patch(`/api/tasks/${own.id}/fields`, { opId: op(), set: { [field.id]: 'KW 46' } })).status).toBe(200);
    expect((await api.patch(`/api/tasks/${other.id}/fields`, { opId: op(), set: { [field.id]: 'Nein' } })).status).toBe(422);
  });

  it('Move optional automations when checking and reopening without switching to the closing', async () => {
    const snap = await snapshot(), list = snap.lists[0], target = snap.statuses.find((s: any) => s.category === 'active');
    const rule = await api.post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe: 'A14', name: 'Abgehakt einsortieren', state: 'active', params: {
      when: { kind: 'completed' }, if: { listId: list.id, openOnly: false }, then: [{ kind: 'status', statusId: target.id }],
    } });
    expect(rule.status).toBe(201);
    const task = await create(); const done = (await update(task, { completed: true })).data;
    const { runOneJob } = await import('../src/platform/jobs.js');
    for (let i = 0; i < 50 && await runOneJob(); i++) { /* drain */ }
    const after = (await api.get(`/api/tasks/${task.id}`)).data;
    expect(after.statusId).toBe(target.id);
    expect(after.completedAt).toBe(done.completedAt);
    const runs = (await api.get(`/api/automations/${rule.data.id}/runs`)).data.items;
    expect(runs).toHaveLength(1); expect(runs[0].state).toBe('done');
    const reopenRule = await api.post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe: 'A14', name: 'Wieder aufnehmen', state: 'active', params: {
      when: { kind: 'reopened' }, if: { listId: list.id, openOnly: true }, then: [{ kind: 'status', statusId: task.statusId }],
    } });
    expect(reopenRule.status).toBe(201);
    expect((await api.post(`/api/tasks/${task.id}/reopen`, { opId: op(), expectedVersion: after.version })).status).toBe(200);
    for (let i = 0; i < 50 && await runOneJob(); i++) { /* drain */ }
    expect((await api.get(`/api/tasks/${task.id}`)).data).toMatchObject({ statusId: task.statusId, completedAt: null });
    expect((await api.get(`/api/automations/${reopenRule.data.id}/runs`)).data.items[0].state).toBe('done');
  });
  it('restores the previous column on undo before or after a completion rule runs', async () => {
    const active = (await snapshot()).statuses.find((s: any) => s.category === 'active');
    expect((await api.post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe: 'A14', name: 'Move completed', state: 'active', params: {
      when: { kind: 'completed' }, if: { openOnly: false }, then: [{ kind: 'column', role: 'done' }],
    } })).status).toBe(201);
    const { runOneJob } = await import('../src/platform/jobs.js');
    const drain = async () => { for (let i = 0; i < 50 && await runOneJob(); i++) { /* drain */ } };
    for (const mode of ['early', 'late', 'patch']) {
      const current = (await update(await create(), { statusId: active.id })).data;
      const done = (await update(current, { completed: true })).data;
      if (mode !== 'early') {
        await drain();
        expect((await api.get(`/api/tasks/${current.id}`)).data.statusId).not.toBe(active.id);
      }
      const result = mode === 'patch' ? await update(done, { completed: false }) :
        await api.post(`/api/tasks/${current.id}/reopen`, { opId: op(), expectedVersion: done.version });
      expect(result.status).toBe(200);
      await drain();
      expect((await api.get(`/api/tasks/${current.id}`)).data).toMatchObject({ statusId: active.id, completedAt: null });
    }
  });

  it('Final Column by type: appears in each list, even if the column is called differently (ADR 0299)', async () => {
    const snap = await snapshot(), first = snap.lists[0];
    const second = (await api.post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Redaktion' })).data;
    await api.put(`/api/lists/${second.id}/workflow`, { opId: op(), expectedVersion: second.version, own: true });
    const doneCol = (await snapshot()).statuses.find((s: any) => s.listId === second.id && s.category === 'done');
    expect((await api.patch(`/api/statuses/${doneCol.id}`, { opId: op(), expectedVersion: doneCol.version, patch: { name: 'Ausgespielt' } })).status).toBe(200);
    const rule = (await api.post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe: 'A14', name: 'Abhaken verschiebt', state: 'active', params: {
      when: { kind: 'completed' }, if: { openOnly: false }, then: [{ kind: 'column', role: 'done' }],
    } })).data;
    const a = await create(first.id), b = await create(second.id);
    await update(a, { completed: true }); await update(b, { completed: true });
    const { runOneJob } = await import('../src/platform/jobs.js');
    for (let i = 0; i < 50 && await runOneJob(); i++) { /* drain */ }
    expect((await api.get(`/api/tasks/${a.id}`)).data.statusId).toBe(snap.statuses.find((s: any) => s.category === 'done').id);
    const bAfter = (await api.get(`/api/tasks/${b.id}`)).data;
    expect(bAfter.statusId).toBe(doneCol.id); expect(bAfter.completedAt).not.toBeNull();
    const runs = (await api.get(`/api/automations/${rule.id}/runs`)).data.items;
    expect(runs.map((r: any) => r.state)).toEqual(['done', 'done']);
    expect(runs.some((r: any) => r.effects.includes('Nach „Ausgespielt“ verschieben'))).toBe(true);
    // List condition calls both lists
    const limited = (await api.post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe: 'A14', name: 'Nur Redaktion', state: 'active', params: {
      when: { kind: 'completed' }, if: { listId: second.id, openOnly: false }, then: [{ kind: 'column', role: 'done' }],
    } })).data;
    const c = await create(first.id); await update(c, { completed: true });
    for (let i = 0; i < 50 && await runOneJob(); i++) { /* drain */ }
    const why = (await api.get(`/api/automations/${limited.id}/runs`)).data.items[0];
    expect(why.reason).toContain('„Redaktion“');
  });

  it('Change of list with target column receives subtasks, closure and historical field values', async () => {
    const snap = await snapshot(), first = snap.lists[0];
    const target = (await api.post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Ziel' })).data;
    await api.put(`/api/lists/${target.id}/workflow`, { opId: op(), expectedVersion: target.version, own: true });
    const columns = (await snapshot()).statuses.filter((s: any) => s.listId === target.id);
    const chosen = columns.find((s: any) => s.category === 'active');
    const field = (await api.post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Plan', kind: 'text', listIds: [first.id] })).data;
    let task = await create(first.id);
    await api.patch(`/api/tasks/${task.id}/fields`, { opId: op(), set: { [field.id]: 'Bleibt' } });
    const sub = (await api.post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Kind', parentId: task.id })).data;
    task = (await api.get(`/api/tasks/${task.id}`)).data;
    task = (await update(task, { completed: true })).data;
    const move = await api.post(`/api/tasks/${task.id}/move`, { opId: op(), expectedVersion: task.version, listId: target.id, targetStatusId: chosen.id });
    expect(move.status).toBe(200);
    expect(move.data).toMatchObject({ id: task.id, listId: target.id, statusId: chosen.id, completedAt: task.completedAt, fields: { [field.id]: 'Bleibt' } });
    const child = (await api.get(`/api/tasks/${sub.id}`)).data;
    expect(child.listId).toBe(target.id); expect(columns.some((s: any) => s.id === child.statusId)).toBe(true);
    expect((await api.post(`/api/tasks/${task.id}/move`, { opId: op(), expectedVersion: move.data.version, listId: first.id, targetStatusId: chosen.id })).status).toBe(422);
  });

  it('List-related automations follow column IDs when disconnecting and returning', async () => {
    const snap = await snapshot(), list = snap.lists[0], goal = snap.statuses.find((s: any) => s.category === 'active');
    const rule = (await api.post(`/api/projects/${pid}/automations`, { opId: op(), id: randomUUID(), recipe: 'A14', name: 'Listenregel', state: 'active', params: {
      when: { kind: 'completed' }, if: { listId: list.id, openOnly: false }, then: [{ kind: 'status', statusId: goal.id }],
    } })).data;
    const own = (await api.put(`/api/lists/${list.id}/workflow`, { opId: op(), expectedVersion: list.version, own: true })).data;
    const columns = (await snapshot()).statuses.filter((s: any) => s.listId === list.id);
    let task = await create(list.id); task = (await update(task, { completed: true })).data;
    const { runOneJob } = await import('../src/platform/jobs.js');
    for (let i = 0; i < 50 && await runOneJob(); i++) { /* drain */ }
    const done = (await api.get(`/api/tasks/${task.id}`)).data;
    expect(done.statusId).toBe(columns.find((s: any) => s.name === goal.name).id);
    expect(done.completedAt).toBe(task.completedAt);
    const mapping = Object.fromEntries(columns.map((s: any) => [s.id, snap.statuses.find((d: any) => d.name === s.name).id]));
    expect((await api.put(`/api/lists/${list.id}/workflow`, { opId: op(), expectedVersion: own.version, own: false, mapping })).status).toBe(200);
    expect((await api.get(`/api/tasks/${task.id}`)).data).toMatchObject({ statusId: goal.id, completedAt: task.completedAt });
    expect((await snapshot()).statuses.some((s: any) => s.listId === list.id)).toBe(false);
    expect((await api.get(`/api/automations/${rule.id}/runs`)).data.items[0].state).toBe('done');
  });

  it('Project copy receives list flows and field assignments with new IDs', async () => {
    const list = (await snapshot()).lists[0];
    await api.put(`/api/lists/${list.id}/workflow`, { opId: op(), expectedVersion: list.version, own: true });
    const field = (await api.post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Datum', kind: 'date', listIds: [list.id] })).data;
    const task = await create(list.id);
    await api.patch(`/api/tasks/${task.id}/fields`, { opId: op(), set: { [field.id]: '2026-11-12' } });
    const copy = await api.post(`/api/projects/${pid}/duplicate`, { opId: op(), name: 'Kopie', include: { members: false, tasks: true } });
    expect(copy.status).toBe(201);
    const copied = (await api.get(`/api/projects/${copy.data.id}/snapshot`)).data;
    const newList = copied.lists[0]; expect(newList).toMatchObject({ ownWorkflow: true });
    expect(copied.statuses.filter((s: any) => s.listId === newList.id)).toHaveLength(3);
    expect(copied.fields[0].listIds).toEqual([newList.id]); expect(copied.fields[0].id).not.toBe(field.id);
    const tasks = (await api.get(`/api/projects/${copy.data.id}/table?state=all`)).data.items;
    expect(tasks).toHaveLength(1); expect(tasks[0].fields[copied.fields[0].id]).toBe('2026-11-12');
    expect(copied.statuses.some((s: any) => s.id === tasks[0].statusId && s.listId === newList.id)).toBe(true);
  });

  it('Repetition and undo work without a completed column', async () => {
    const snap = await snapshot(); const done = snap.statuses.find((s: any) => s.category === 'done');
    await api.patch(`/api/statuses/${done.id}`, { opId: op(), expectedVersion: done.version, patch: { category: 'active' } });
    let task = await create(); task = (await update(task, { repeat: { unit: 'week', interval: 1, basis: 'due' }, dueDate: '2027-01-11' })).data;
    task = (await update(task, { completed: true })).data;
    const all = (await api.get(`/api/projects/${pid}/table?state=all`)).data.items;
    expect(all).toHaveLength(2); expect(all.find((t: any) => t.id !== task.id)).toMatchObject({ completedAt: null, dueDate: '2027-01-18' });
    const undo = await api.post(`/api/tasks/${task.id}/reopen`, { opId: op(), expectedVersion: task.version });
    expect(undo.status).toBe(200); expect(undo.data).toMatchObject({ successor: 'removed', task: { statusId: task.statusId, completedAt: null } });
  });

  it('Private list columns and fields are hidden; deliberately shifted values remain readable', async () => {
    const user = await inviteNewUser(app, admin, ws, `mitglied-${randomUUID()}@werft.test`);
    await api.post(`/api/projects/${pid}/members`, { opId: op(), userId: user.id });
    const other = client(app, user.cookie);
    const area = (await api.post(`/api/projects/${pid}/areas`, { opId: op(), id: randomUUID(), name: 'Vertraulich' })).data;
    const list = (await api.post(`/api/projects/${pid}/lists`, { opId: op(), name: 'Privat', areaId: area.id })).data;
    expect((await api.put(`/api/lists/${list.id}/workflow`, { opId: op(), expectedVersion: list.version, own: true })).status).toBe(200);
    const field = (await api.post(`/api/projects/${pid}/fields`, { opId: op(), name: 'Privates Feld', kind: 'text', listIds: [list.id] })).data;
    const secret = await create(list.id);
    await api.patch(`/api/tasks/${secret.id}/fields`, { opId: op(), set: { [field.id]: 'Mitnehmen' } });
    const column = (await snapshot()).statuses.find((s: any) => s.listId === list.id);
    await api.post(`/api/projects/${pid}/status-rules`, { opId: op(), id: randomUUID(), statusId: column.id, kind: 'field', ref: 'dueDate' });
    expect((await api.patch(`/api/areas/${area.id}`, { opId: op(), expectedVersion: area.version, patch: { visibility: 'team' } })).status).toBe(200);
    const visible = (await other.get(`/api/projects/${pid}/snapshot`)).data;
    expect(visible.statuses.some((s: any) => s.listId === list.id)).toBe(false);
    expect(visible.fields.some((f: any) => f.id === field.id)).toBe(false);
    expect((await other.patch(`/api/statuses/${column.id}`, { opId: op(), expectedVersion: column.version, patch: { name: 'Fremd' } })).status).toBe(404);
    const publicTask = await create(visible.lists[0].id);
    expect(JSON.stringify((await other.get(`/api/tasks/${publicTask.id}/transitions`)).data)).not.toContain(column.id);
    const current = (await api.get(`/api/tasks/${secret.id}`)).data;
    expect((await api.post(`/api/tasks/${secret.id}/move`, { opId: op(), expectedVersion: current.version, listId: visible.lists[0].id, targetStatusId: visible.statuses[0].id })).status).toBe(200);
    expect((await other.get(`/api/tasks/${secret.id}`)).data.fields[field.id]).toBe('Mitnehmen');
    expect((await other.get(`/api/projects/${pid}/snapshot`)).data.fields.some((f: any) => f.id === field.id)).toBe(true);
  });

});
