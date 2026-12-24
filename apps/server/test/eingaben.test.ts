import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** Etappe D: Anlegen einer Aufgabe lehnt unbekannte Felder ab, statt sie still zu ignorieren */
dbDescribe('Eingaben beim Anlegen', () => {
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

  it('unbekannte Felder → 400 mit Hinweis, bekannte gehen', async () => {
    const bad = await client(app, cookie).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Strom', repeat: { unit: 'week' } });
    expect(bad.status).toBe(400);
    expect(JSON.stringify(bad.data.fieldErrors)).toContain('repeat');
    const ok = await client(app, cookie).post(`/api/projects/${pid}/tasks`, { opId: op(), title: 'Strom', dueDate: '2026-11-03' });
    expect(ok.status).toBe(201);
  });

  it('W05: Priorität und Labels gleich beim Anlegen; unbekanntes Label → 422, nichts angelegt', async () => {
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
