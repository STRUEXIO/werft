import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Project schedule changes', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let cookie: string;
  let projectId: string;
  let first: { id: string; version: number };
  let second: { id: string; version: number };
  let third: { id: string; version: number };
  const asUser = () => client(app, cookie);
  const read = async (id: string) => (await asUser().get<{ startDate: string | null; dueDate: string | null; version: number }>(`/api/tasks/${id}`)).data;

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const setup = await setupInstance(app);
    cookie = setup.cookie;
    projectId = (await asUser().post<{ id: string }>(`/api/workspaces/${setup.workspaceId}/projects`, { opId: op(), name: 'Schedule review' })).data.id;
    const create = async (title: string, dueDate: string) => {
      const result = await asUser().post<{ id: string; version: number }>(`/api/projects/${projectId}/tasks`, { opId: op(), title, dueDate });
      expect(result.status).toBe(201);
      return result.data;
    };
    first = await create('First', '2027-02-02');
    second = await create('Second', '2027-02-03');
    third = await create('Third', '2027-02-04');
    expect((await asUser().patch(`/api/tasks/${third.id}`, { opId: op(), expectedVersion: third.version, patch: { startDate: '2027-02-04' } })).status).toBe(200);
    expect((await asUser().patch(`/api/tasks/${second.id}/dependencies`, { opId: op(), add: [first.id], remove: [] })).status).toBe(200);
    expect((await asUser().patch(`/api/tasks/${third.id}/dependencies`, { opId: op(), add: [second.id], remove: [] })).status).toBe(200);
  });

  it('binds the selected spacing to the preview and undoes the entire working-day batch', async () => {
    const url = `/api/projects/${projectId}/schedule`;
    const input = { taskId: first.id, dueDate: '2027-02-05', workdays: true };
    const preview = await asUser().post<{ signature: string; moves: { to: string }[] }>(url + '/preview', input);
    expect(preview.data.moves.map(m => m.to)).toEqual(['2027-02-05', '2027-02-08', '2027-02-09']);
    const batch = { ...input, signature: preview.data.signature };
    expect((await asUser().post(url + '/apply', { ...batch, workdays: false, opId: op() })).status).toBe(409);
    const operationId = op();
    expect((await asUser().post(url + '/apply', { ...batch, opId: operationId })).status).toBe(200);
    expect((await read(third.id)).dueDate).toBe('2027-02-09');
    expect((await asUser().post(url + '/undo', { operationId, opId: op() })).status).toBe(200);
    expect((await read(third.id)).dueDate).toBe('2027-02-04');
  });

  it('previews, applies atomically, rejects stale plans and undoes the batch', async () => {
    const url = `/api/projects/${projectId}/schedule`;
    const preview = await asUser().post<{ signature: string; moves: { taskId: string; to: string }[]; impacts: { taskId: string; bufferBefore: number | null; bufferAfter: number | null }[] }>(`${url}/preview`, { taskId: first.id, dueDate: '2027-02-06' });
    expect(preview.status).toBe(200);
    expect(preview.data.moves.map(({ taskId, to }) => [taskId, to])).toEqual([
      [first.id, '2027-02-06'], [second.id, '2027-02-07'], [third.id, '2027-02-08'],
    ]);
    expect(preview.data.impacts).toHaveLength(3);
    expect(preview.data.impacts.find(impact => impact.taskId === second.id)).toMatchObject({ bufferBefore: 0, bufferAfter: 0 });
    expect((await asUser().post(`${url}/apply`, { taskId: first.id, dueDate: '2027-02-07', signature: preview.data.signature, opId: op() })).status).toBe(409);
    expect((await read(first.id)).dueDate).toBe('2027-02-02');
    const operationId = op();
    const input = { taskId: first.id, dueDate: '2027-02-06', signature: preview.data.signature, opId: operationId };
    const applied = await asUser().post<{ changes: unknown[] }>(`${url}/apply`, input);
    expect(applied.status).toBe(200);
    expect(applied.data.changes).toHaveLength(3);
    expect((await asUser().post(`${url}/apply`, input)).data).toEqual(applied.data);
    expect((await read(third.id)).dueDate).toBe('2027-02-08');
    expect((await read(third.id)).startDate).toBe('2027-02-08');
    expect((await asUser().post(`${url}/apply`, { ...input, opId: op() })).status).toBe(409);
    const undone = await asUser().post<{ restored: number }>(`${url}/undo`, { operationId, opId: op() });
    expect(undone.data.restored).toBe(3);
    expect((await read(first.id)).dueDate).toBe('2027-02-02');
    expect((await read(third.id)).dueDate).toBe('2027-02-04');
    expect((await read(third.id)).startDate).toBe('2027-02-04');
  });

  it('moves a timeline bar without shortening its duration and restores both dates', async () => {
    const url = `/api/projects/${projectId}/schedule`;
    const original = await read(first.id);
    expect((await asUser().patch(`/api/tasks/${first.id}`, { opId: op(), expectedVersion: original.version, patch: { startDate: '2027-02-01' } })).status).toBe(200);
    const plan = await asUser().post<{ signature: string; moves: { taskId: string; startTo?: string }[] }>(`${url}/preview`, { taskId: first.id, dueDate: '2027-02-06', startDate: '2027-02-05' });
    expect(plan.status).toBe(200);
    expect(plan.data.moves.find(move => move.taskId === first.id)?.startTo).toBe('2027-02-05');
    const operationId = op();
    expect((await asUser().post(`${url}/apply`, { taskId: first.id, dueDate: '2027-02-06', startDate: '2027-02-05', signature: plan.data.signature, opId: operationId })).status).toBe(200);
    expect(await read(first.id)).toMatchObject({ startDate: '2027-02-05', dueDate: '2027-02-06' });
    expect((await asUser().post(`${url}/undo`, { operationId, opId: op() })).status).toBe(200);
    expect(await read(first.id)).toMatchObject({ startDate: '2027-02-01', dueDate: '2027-02-02' });
  });

  it('restores an absent start date after undo', async () => {
    const url = `/api/projects/${projectId}/schedule`;
    const original = await read(second.id);
    expect(original.startDate).toBeNull();
    const preview = await asUser().post<{ signature: string }>(`${url}/preview`, { taskId: second.id, dueDate: original.dueDate, startDate: '2027-02-03' });
    expect(preview.status).toBe(200);
    const operationId = op();
    expect((await asUser().post(`${url}/apply`, { taskId: second.id, dueDate: original.dueDate, startDate: '2027-02-03', signature: preview.data.signature, opId: operationId })).status).toBe(200);
    expect((await read(second.id)).startDate).toBe('2027-02-03');
    expect((await asUser().post(`${url}/undo`, { operationId, opId: op() })).status).toBe(200);
    expect((await read(second.id)).startDate).toBeNull();
  });

  it('lists conflicts and preserves milestone dates', async () => {
    const url = `/api/projects/${projectId}/schedule`;
    const current = await read(third.id);
    expect((await asUser().patch(`/api/tasks/${third.id}`, { opId: op(), expectedVersion: current.version, patch: { milestone: true } })).status).toBe(200);
    const preview = await asUser().post<{ signature: string; unresolved: string[] }>(`${url}/preview`, { taskId: first.id, dueDate: '2027-02-06' });
    expect(preview.data.unresolved).toContain(third.id);
    expect((await asUser().post(`${url}/apply`, { taskId: first.id, dueDate: '2027-02-06', signature: preview.data.signature, opId: op() })).status).toBe(422);
    expect((await read(first.id)).dueDate).toBe('2027-02-02');
    const conflict = await asUser().get<{ items: { taskId: string }[] }>(`${url}/conflicts`);
    expect(conflict.status).toBe(200);
    expect(conflict.data.items).toEqual([]);
  });

  it('rejects the entire undo after an intervening edit on one successor', async () => {
    const url = `/api/projects/${projectId}/schedule`;
    const current = await read(third.id);
    await asUser().patch('/api/tasks/' + third.id, { opId: op(), expectedVersion: current.version, patch: { milestone: false, startDate: null } });
    const input = { taskId: first.id, dueDate: '2027-02-06' };
    const preview = await asUser().post<{ signature: string }>(url + '/preview', input);
    const operationId = op();
    expect((await asUser().post(url + '/apply', { ...input, signature: preview.data.signature, opId: operationId })).status).toBe(200);
    const moved = await read(third.id);
    expect(moved.dueDate).toBe('2027-02-08');
    expect((await asUser().patch('/api/tasks/' + third.id, { opId: op(), expectedVersion: moved.version, patch: { dueDate: '2027-02-10' } })).status).toBe(200);
    expect((await asUser().post(url + '/undo', { operationId, opId: op() })).status).toBe(409);
    expect((await read(first.id)).dueDate).toBe(input.dueDate);
    expect((await read(third.id)).dueDate).toBe('2027-02-10');
  });
});
