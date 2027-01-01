import { expect, it } from 'vitest';
import { client, dbDescribe, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

dbDescribe('Comment and complete', () => {
  it('rolls back both changes on a conflict and replays one committed result', async () => {
    await resetDatabase();
    const app = await makeApp();
    const { cookie, workspaceId } = await setupInstance(app);
    const api = client(app, cookie);
    const project = await api.post(`/api/workspaces/${workspaceId}/projects`, { opId: op(), name: 'Review' });
    const task = (await api.post(`/api/projects/${project.data.id}/tasks`, { opId: op(), title: 'Review' })).data;
    const path = '/api/tasks/' + task.id;
    const send = (payload: object) => api.post(path + '/comments/complete', payload);
    const input = { opId: op(), body: 'Reviewed', expectedVersion: task.version };
    const comments = async () => (await api.get(path + '/comments')).data.items;
    expect((await send({ ...input, expectedVersion: task.version + 1 })).status).toBe(409);
    expect(await comments()).toEqual([]);
    expect((await api.get(path)).data.completedAt).toBeNull();
    const [a, b] = await Promise.all([send(input), send(input)]);
    expect([a.status, b.status]).toEqual([201, 201]);
    expect(a.data.comment.id).toBe(b.data.comment.id);
    expect(a.data.task.completedAt).toBeTruthy();
    expect(a.data.task.commentCount).toBe(1);
    expect((await send({ ...input, opId: op(), expectedVersion: a.data.task.version })).status).toBe(422);
    expect((await api.get(path)).data.version).toBe(task.version + 1);
    expect(await comments()).toMatchObject([{ body: input.body }]);
  });
});
