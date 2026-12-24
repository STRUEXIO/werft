import { beforeAll, expect, it } from 'vitest';
import { client, dbDescribe, makeApp, op, resetDatabase, setupInstance } from './helpers.js';

/** 0.331: Projekte & Boards in den Arbeitsgruppen-Einstellungen nennen den Zustand (aktiv, archiviert, Papierkorb). */
dbDescribe('Arbeitsgruppe: Projekte mit Zustand', () => {
  let app: Awaited<ReturnType<typeof makeApp>>;
  let admin: string, ws: string;
  const as = () => client(app, admin);
  const make = async (name: string) => (await as().post(`/api/workspaces/${ws}/projects`, { opId: op(), name })).data as { id: string; version: number };

  beforeAll(async () => {
    await resetDatabase();
    app = await makeApp();
    ({ cookie: admin, workspaceId: ws } = await setupInstance(app));
  });

  it('aktiv, archiviert und im Papierkorb mit Löschdatum; endgültig gelöscht verschwindet', async () => {
    await make('Aktiv');
    const b = await make('Archiv');
    const c = await make('Weg');
    expect((await as().patch(`/api/projects/${b.id}`, { opId: op(), expectedVersion: b.version, patch: { archived: true } })).status).toBe(200);
    const cv = (await as().get(`/api/projects/${c.id}`)).data.version;
    expect((await as().post(`/api/projects/${c.id}/trash`, { opId: op(), expectedVersion: cv })).status).toBe(200);
    const items = (await as().get(`/api/workspaces/${ws}/design-projects`)).data.items as { name: string; state: string; purgeOn: string | null; version: number }[];
    const by = Object.fromEntries(items.map((x) => [x.name, x]));
    expect(by.Aktiv).toMatchObject({ state: 'active', purgeOn: null });
    expect(by.Archiv).toMatchObject({ state: 'archived', purgeOn: null });
    expect(by.Weg!.state).toBe('trashed');
    expect(by.Weg!.purgeOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect((await as().post(`/api/workspaces/${ws}/trash/${c.id}/purge`, { opId: op(), confirmName: 'Weg' })).status).toBe(200);
    const after = ((await as().get(`/api/workspaces/${ws}/design-projects`)).data.items as { name: string }[]).map((x) => x.name);
    expect(after).not.toContain('Weg');
  });
});
