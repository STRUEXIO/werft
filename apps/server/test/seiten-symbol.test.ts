import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** 0.291 (ADR 0297): Notizseiten mit optionalem Symbol und Farbe – gespeichert, kopiert, geprüft */
dbDescribe('Seiten: Symbol und Farbe', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let cookie: string;
  let pid: string;
  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    const s = await setupInstance(app);
    cookie = s.cookie;
    pid = (await client(app, cookie).post(`/api/workspaces/${s.workspaceId}/projects`, { opId: op(), name: 'Redaktion' })).data.id;
  });

  it('setzen, zurücksetzen, ungültiges ablehnen', async () => {
    const a = client(app, cookie);
    const p = (await a.post(`/api/projects/${pid}/pages`, { opId: op(), title: 'Newsletter' })).data;
    expect(p).toMatchObject({ icon: null, color: null });
    const r = await a.patch(`/api/pages/${p.id}`, { opId: op(), expectedVersion: p.version, patch: { icon: 'newspaper', color: '#dc2626' } });
    expect(r.status).toBe(200);
    expect(r.data).toMatchObject({ icon: 'newspaper', color: '#dc2626' });
    expect((await a.patch(`/api/pages/${p.id}`, { opId: op(), expectedVersion: r.data.version, patch: { color: 'rot' } })).status).toBe(400);
    expect((await a.patch(`/api/pages/${p.id}`, { opId: op(), expectedVersion: r.data.version, patch: { icon: 'gibtsnicht' } })).status).toBe(400);
    const off = await a.patch(`/api/pages/${p.id}`, { opId: op(), expectedVersion: r.data.version, patch: { icon: null, color: null } });
    expect(off.data).toMatchObject({ icon: null, color: null });
  });
});
