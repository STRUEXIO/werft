import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** Stage D: Creating a task rejects unkncustom fields instead of silently ignoring them */
dbDescribe('Entries at creation', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let cookie: string;
  let pid: string;
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    let ws: string;
    ({ cookie, workspaceId: ws } = await setupInstance(app));
    pid = (await client(app, cookie).post(`/api/workspaces/${ws}/projects`, { opId: op(), name: 'Messe' })).data.id;
  });

  it('unkncustom fields → 400 with indication, known go', async () => {
    const bad = await client(app, cookie).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Strom', repeat: { unit: 'week' } });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.data.fieldErrors)).toContain('repeat');
    const ok = await client(app, cookie).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Strom', dueDate: '2026-11-03' });
    expect(ok.status).toBe(201);
  });

  it('W05: Priority and labels at the same time; unknown label → 422, nothing created', async () => {
    const label = (await client(app, cookie).post(`/api/projects/${pid}/labels`, { opId: op(), name: 'Technik', color: 'blue' })).data;
    const created = await client(app, cookie).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Kabel', priority: 2, labelIds: [label.id] });
    expect(created.status).toBe(201);
    expect([created.data.priority, created.data.labelIds]).toEqual([2, [label.id]]);
    const before = (await client(app, cookie).get(`/api/projects/${pid}/table?state=all`)).data.total;
    const wrong = await client(app, cookie).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Kabel 2', labelIds: ['00000000-0000-4000-8000-000000000000'] });
    expect(wrong.status).toBe(422);
    expect((await client(app, cookie).get(`/api/projects/${pid}/table?state=all`)).data.total).toBe(before);
  });
});
